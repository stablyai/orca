"""groups.py <set> [<index>]: the groups of flood rows as JSON, or the rows of one."""
import json
import sys

if sys.argv[1] == "trial":
    known = [("reveal", r, 1000, t) for r in (1, 6, 15, 60) for t in ("node", "bun")] + [("visible", 15, 1000, "node"), ("reveal", 6, 300, "node")]
    groups = [known, known]
else:
    groups = [[(s, r, d, t) for d in (50, 300, 1000) for t in ("node", "bun")] for s in ("visible", "reveal") for r in (1, 6, 15, 60)]
if len(sys.argv) > 2:
    for row in groups[int(sys.argv[2])]:
        print(*row)
else:
    print(json.dumps(list(range(len(groups)))))
