"""cost.py <out...>: the current head, the fix and main side by side, median and worst of five lengths."""
import collections
import json
import sys

NAMES = [("mainfg", "main"), ("finalg", "ours"), ("fixg", "fix")]
FIELDS = [("completeMs", "complete"), ("firstMs", "last line"), ("staleMs", "stale"), ("sentKB", "sent KB"), ("maxQueuedKB", "queue KB"), ("cpu", "server ms"), ("appCpu", "app ms"), ("pictures", "pictures"), ("srvWorst", "loop ms"), ("extra", "extra")]
rows = collections.defaultdict(lambda: collections.defaultdict(list))
for path in sys.argv[1:]:
    for text in open(path):
        run = json.loads(text)
        if "fail" in run:
            print("FAILED", text[:300])
            continue
        rows[(run["scen"], run["rate"], run["delay"], run["rt"], run["link"])][run["name"]].append(run)
for key, builds in rows.items():
    print("\n##", *key)
    for name, title in NAMES:
        runs = sorted(builds[name], key=lambda run: float(run["seconds"]))
        cells = []
        for field, label in FIELDS:
            values = [10**6 if run[field] is None else run[field] for run in runs]
            middle, worst = sorted(values)[len(values) // 2], max(values)
            cells.append(f"{label} {'never' if middle == 10**6 else middle}/{'never' if worst == 10**6 else worst}")
        wrong = sum(not run["right"] or bool(run["gapsLeft"]) for run in runs)
        print(f"{title:5} n{len(runs)} wrong {wrong} |", " | ".join(cells))
        print("      complete by length:", [run["completeMs"] for run in runs], "last line:", [run["firstMs"] for run in runs])
