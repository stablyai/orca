"""table.py <files...>: MB, median of the runs (lowest-highest)."""
import collections
import json
import os
import statistics
import sys

groups = collections.defaultdict(list)
for path in sys.argv[1:]:
    r = json.load(open(path))
    row, arm, _ = os.path.basename(path)[:-5].rsplit('.', 2)
    if 'fail' in r:
        print('FAILED', path, r['fail'][:300])
        continue
    end = r['flood']['end'] - r['flood']['start']
    p = r['probe']
    mb = lambda x: x / 1e6
    ticks = [x for x in p if x[0] == 'tick']
    gcs = [x for x in p if x[0] == 'gc']
    server = {t: dict(map(tuple, q)).get(r['pid'], 0) for t, q in r['pss']}
    others = {t: sum(m for pid, m in q if pid != r['pid']) for t, q in r['pss']}
    last = lambda a, lo, hi: [x for x in a if lo <= x[1] <= hi]
    med = lambda a, k: mb(statistics.median(x[k] for x in a)) if a else float('nan')
    v = collections.OrderedDict()
    v['before'] = med(last(ticks, -5000, 0), 2)
    v['flood rss med'] = med(last(ticks, 20000, end), 2)
    v['flood rss max'] = max(mb(x[2]) for x in last(ticks, 0, end))
    use = lambda x: x[4] + x[5]
    if r['mode'] == 'natural':
        for s in (10, 30, 58):
            v[f'idle {s}s'] = med(last(ticks, end + s * 1000 - 3000, end + s * 1000), 2)
        v['idle use'] = mb(use(last(ticks, 0, end + 58000)[-1]))
    else:
        during = last(gcs, 20000, end)
        v['live med'] = mb(statistics.median(map(use, during)))
        v['live max'] = mb(max(map(use, during)))
    v['after gc rss'] = mb(gcs[-1][2])
    v['after gc live'] = mb(use(gcs[-1]))
    v['server pss end'] = list(server.values())[-1]
    v['others pss end'] = list(others.values())[-1]
    v['pictures'] = len([x for x in r['pictures'] if 0 <= x[0] <= end])
    v['picture MB'] = mb(max((x[2] for x in r['pictures']), default=0))
    v['flood MB'] = r['flood']['sent'] / 1e6
    v['sent MB'] = r['seen']['bytes'] / 1e6
    groups[row, r['runtime'], r['mode'], arm].append(v)
for key in sorted(groups):
    runs = groups[key]
    print(*key, f'n={len(runs)}', '|', '; '.join(
        f'{k} {statistics.median(r[k] for r in runs):.0f}' + (f' ({min(r[k] for r in runs):.0f}-{max(r[k] for r in runs):.0f})' if len(runs) > 1 else '')
        for k in runs[0]))
