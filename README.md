# Road trip map

An interactive map of the road trip: real driving routes, day-by-day stops,
hotels, and what's still to decide.

Live: https://akekade.github.io/2026-new-years-road-trip/ (redeployed on every push to `main`).

## Run it locally

```sh
python3 -m http.server -d site 8000
```

Then open http://localhost:8000. (Opening `index.html` straight from disk won't
work: the page loads its data with `fetch`.) Link to a day with `#day-1` … `#day-9`.

## Change the plan

1. Edit `site/data/trip.json`. It is the only place trip facts live: places and
   their coordinates, days (`route` is the list of place ids to drive through),
   stops, hotels, warnings, alternatives and open decisions. Leave `miles` out of
   a day to use the routed distance; a day with an empty `route` is a stay-put day.
2. If any `route` or a coordinate changed, rebuild the road geometry:

   ```sh
   python3 tools/build_routes.py
   ```

   It prints each day's routed miles beside the plan's miles; a big gap usually
   means a wrong coordinate. To find a coordinate:
   `python3 tools/build_routes.py geocode "Hotel name, City, ST"`.

Basemap: OpenFreeMap (OpenStreetMap data). Routing: OSRM demo server, at build time only.
