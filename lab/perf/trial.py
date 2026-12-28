# LAB ONLY. python3 -I trial.py <file.jsonl>   what may be read of a trial: failures, clock times, orders, and memory noise between the two identical servers
import collections, json, math, statistics as st, sys
rows = [json.loads(l) for f in sys.argv[1:] for l in open(f)]
print('rounds', len({r['r'] for r in rows}), 'rows', len(rows), collections.Counter(r['op'] + ' ' + r['v'] for r in rows if 'err' in r))
for r in rows:
    if 'err' in r: print('FAILED', r['r'], r['op'], r['v'], r['err'])
count = collections.defaultdict(collections.Counter); orders = collections.defaultdict(set)
for r in rows:
    count[r['op']][r['v']] += 1
    if 'order' in r: orders[r['op']].add(' > '.join(r['order']))
for op, c in count.items(): print(f'{op:14}', dict(c), 'orders', len(orders[op]))
print('dialogs', collections.Counter((r['v'], w) for r in rows for w in r.get('why', [])))
print('quiet seconds', sorted({r['quiet'] for r in rows if 'quiet' in r}))
for op in ('chat1', 'chat5', 'idle', 'after'):
    for f in ('a', 'tree', 'rss', 'treeRss'):
        d = collections.defaultdict(dict)
        for r in rows:
            if r['op'] == op and 'err' not in r and r['v'] in ('mainA', 'mainB'): d[r['r']][r['v']] = r[f][0] if isinstance(r[f], list) else r[f]
        x = [100 * math.log(v['mainB'] / v['mainA']) for v in d.values() if len(v) == 2]
        if len(x) > 1: print(f"{op} {f:8} n {len(x)} mainB-mainA % {[round(v, 1) for v in x]} sd {st.stdev(x):.1f} rms {st.mean(v * v for v in x) ** .5:.1f}")
