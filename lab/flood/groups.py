"""groups.py <set> [<index>]: the groups of flood rows as JSON, or the rows of one."""
import json
import sys

if sys.argv[1] == "trial":
    known = [("reveal", r, 1000, t) for r in (1, 6, 15, 60) for t in ("node", "bun")] + [("visible", 15, 1000, "node"), ("reveal", 6, 300, "node")]
    groups = [known, known]
elif sys.argv[1] == "cost":
    # Three builds. The known rows, a link of 1 Mbit/s, and fast floods, whose pictures follow each other.
    known = [("reveal", r, 1000, t) for r in (1, 6, 15, 60) for t in ("node", "bun")] + [("visible", 15, 1000, "node"), ("reveal", 6, 300, "node")]
    slow = [[(s, r, d, t, 125000) for s in ("reveal", "visible") for r in (1, 6)] for d, t in ((50, "node"), (1000, "node"))]
    fast = [[(s, r, d, t) for s in ("visible", "reveal") for r in (15, 60) for t in ("node", "bun")] for d in (50, 300)]
    fast.append([("visible", r, 1000, t) for r in (1, 6, 15, 60) for t in ("node", "bun")])
    groups = [known, *slow, *fast]
elif sys.argv[1] == "end":
    # The rows named in the rule for the extra picture; the first group runs each length four times.
    groups = [[("reveal", 60, d, "bun") for d in (1000, 50)], [("reveal", r, 1000, t) for r in (1, 6) for t in ("node", "bun")]]
    groups += [[(s, r, d, "node", 125000) for r in (1, 6)] for d in (1000, 50) for s in ("reveal", "visible")]
elif sys.argv[1] == "long":
    # Long enough that no wait on the slow link is cut off by the end of the flood.
    groups = [[(s, r, 1000, "node", 125000) for r in (1, 6)] for s in ("reveal", "visible")] + [[(s, r, 50, "node", 125000) for r in (1, 6)] for s in ("reveal", "visible")]
elif sys.argv[1] == "more":
    # Rule B of set 6: rows named in plan.json, each length twice.
    rows = [tuple(row) for row in json.load(open("lab/plan.json"))["rows"]]
    groups = [rows[i : i + 3] for i in range(0, len(rows), 3)]
else:
    groups = [[(s, r, d, t) for d in (50, 300, 1000) for t in ("node", "bun")] for s in ("visible", "reveal") for r in (1, 6, 15, 60)]
if len(sys.argv) > 2:
    for row in groups[int(sys.argv[2])]:
        print(*row)
else:
    print(json.dumps(list(range(len(groups)))))
