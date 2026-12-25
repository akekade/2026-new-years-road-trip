#!/usr/bin/env python3
"""Build site/data/routes.geojson from the waypoints in site/data/trip.json.

Each day's `route` and each alternative's `route` (lists of place ids) is sent
to the public OSRM demo router, which returns real road geometry. The result is
simplified and committed, so the site never calls a router at runtime.

Usage:
    python3 tools/build_routes.py            # rebuild every route
    python3 tools/build_routes.py geocode "Some hotel, City, ST"   # look up a coord

Rerun after editing waypoints in trip.json. It prints each leg's routed miles
next to the plan's miles: a big gap usually means a wrong coordinate.
"""

import json
import sys
import time
import urllib.parse
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TRIP = ROOT / "site" / "data" / "trip.json"
OUT = ROOT / "site" / "data" / "routes.geojson"

OSRM = "https://router.project-osrm.org/route/v1/driving/"
NOMINATIM = "https://nominatim.openstreetmap.org/search?"
USER_AGENT = "roadtrip-map-builder/1.0"
METERS_PER_MILE = 1609.344
# ~25 m at these latitudes: invisible on screen, cuts the file size by ~10x.
SIMPLIFY_DEG = 0.00025


def get_json(url):
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    for attempt in range(4):
        try:
            with urllib.request.urlopen(req, timeout=60) as resp:
                return json.load(resp)
        except OSError as err:
            if attempt == 3:
                raise
            print(f"  retrying after error: {err}", file=sys.stderr)
            time.sleep(2 * (attempt + 1))
    raise AssertionError("unreachable")


def route(coords):
    path = ";".join(f"{lon:.5f},{lat:.5f}" for lon, lat in coords)
    data = get_json(f"{OSRM}{path}?overview=full&geometries=geojson")
    if data.get("code") != "Ok":
        raise RuntimeError(f"OSRM failed for {path}: {data.get('code')} {data.get('message')}")
    best = data["routes"][0]
    return best["geometry"]["coordinates"], best["distance"], best["duration"]


def perpendicular_distance(p, a, b):
    (x, y), (x1, y1), (x2, y2) = p, a, b
    dx, dy = x2 - x1, y2 - y1
    if dx == 0 and dy == 0:
        return ((x - x1) ** 2 + (y - y1) ** 2) ** 0.5
    t = max(0.0, min(1.0, ((x - x1) * dx + (y - y1) * dy) / (dx * dx + dy * dy)))
    return ((x - x1 - t * dx) ** 2 + (y - y1 - t * dy) ** 2) ** 0.5


def simplify(points, tolerance):
    """Iterative Douglas-Peucker (recursion would overflow on long legs)."""
    keep = [False] * len(points)
    keep[0] = keep[-1] = True
    stack = [(0, len(points) - 1)]
    while stack:
        start, end = stack.pop()
        max_dist, index = 0.0, start
        for i in range(start + 1, end):
            d = perpendicular_distance(points[i], points[start], points[end])
            if d > max_dist:
                max_dist, index = d, i
        if max_dist > tolerance:
            keep[index] = True
            stack += [(start, index), (index, end)]
    return [[round(x, 5), round(y, 5)] for (x, y), k in zip(points, keep) if k]


def feature(kind, item, places):
    try:
        coords = [places[pid]["coord"] for pid in item["route"]]
    except KeyError as err:
        raise SystemExit(f"{item['id']}: unknown place id {err} in route")
    line, meters, seconds = route(coords)
    miles = meters / METERS_PER_MILE
    planned = item.get("miles")
    gap = f"  plan {planned} mi ({miles / planned - 1:+.0%})" if planned else ""
    print(f"{item['id']:14} {miles:6.0f} mi  {seconds / 3600:4.1f} h{gap}")
    return {
        "type": "Feature",
        "properties": {
            "id": item["id"],
            "kind": kind,
            "routedMiles": round(miles),
            "routedHours": round(seconds / 3600, 2),
        },
        "geometry": {"type": "LineString", "coordinates": simplify(line, SIMPLIFY_DEG)},
    }


def build():
    trip = json.loads(TRIP.read_text())
    places = trip["places"]
    # A day with fewer than two route points is a stay-put day: nothing to draw.
    features = [feature("day", d, places) for d in trip["days"] if len(d.get("route", [])) >= 2]
    features += [feature("alt", a, places) for a in trip.get("alternatives", [])]
    OUT.write_text(json.dumps({"type": "FeatureCollection", "features": features}, separators=(",", ":")))
    print(f"wrote {OUT.relative_to(ROOT)} ({OUT.stat().st_size / 1024:.0f} KB)")


def geocode(query):
    params = urllib.parse.urlencode({"q": query, "format": "json", "limit": 5, "countrycodes": "us"})
    for hit in get_json(NOMINATIM + params):
        print(f'[{float(hit["lon"]):.5f}, {float(hit["lat"]):.5f}]  {hit["display_name"]}')


if __name__ == "__main__":
    if len(sys.argv) >= 3 and sys.argv[1] == "geocode":
        geocode(" ".join(sys.argv[2:]))
    elif len(sys.argv) == 1:
        build()
    else:
        raise SystemExit(__doc__)
