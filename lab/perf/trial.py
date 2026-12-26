# LAB ONLY. Reads a trial without its timings: how long operations took on the clock, what failed, which orders ran.
import collections, json, sys
rows = [json.loads(l) for f in sys.argv[1:] for l in open(f)]
print('rounds', len({r['r'] for r in rows}), 'rows', len(rows))
for r in rows:
    if 'err' in r: print('failed', r['r'], r['op'], r['v'], r['err'])
orders = collections.defaultdict(collections.Counter)
for r in rows:
    if 'order' in r: orders[r['op']][' > '.join(r['order'])] += 1
for op, c in orders.items(): print(op, 'rows per order:', dict(c))
