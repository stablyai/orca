import json, sys
rows = [json.loads(l) for f in sys.argv[1:] for l in open(f)]
for r in rows:
    if r["op"] in ("idle", "rested", "memory"):
        print(r["job"], "cold" if r["r"] % 2 == 0 else "warm", r["op"], r.get("after", ""), r["v"], "server", r["server"]["Private_Dirty"], "daemon", r["daemon"]["Private_Dirty"])
    if r["op"] == "round": print("FAILED", r)
