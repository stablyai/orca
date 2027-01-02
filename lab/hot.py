"""hot.py NEED.json PROGRAM GAP: ranges of the pages that a start touched, joined over gaps up to GAP bytes."""
import json, os, sys
R = []; L = os.path.getsize(sys.argv[2]); gap = int(sys.argv[3])
for p in sorted(x if isinstance(x, int) else x[0] for x in json.load(open(sys.argv[1]))):
    if R and p * 4096 - R[-1][1] <= gap: R[-1][1] = p * 4096 + 4096
    else: R.append([p * 4096, p * 4096 + 4096])
for a, b in R: print(a, min(b, L))
