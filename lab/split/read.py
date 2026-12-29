# LAB ONLY. read.py <out.jsonl>...   each server against main in the same round; mean over the jobs, 95% interval over rounds. Exploratory.
import collections, json, statistics as st, sys
T = {1: 12.71, 2: 4.30, 3: 3.18, 4: 2.78, 5: 2.57, 6: 2.45, 7: 2.36, 8: 2.31, 9: 2.26, 10: 2.23, 15: 2.13, 20: 2.09, 30: 2.04}
t = lambda n: T.get(n) or next((T[k] for k in sorted(T) if k >= n), 1.98)
rows = [dict(json.loads(l), f=f) for f in sys.argv[1:] for l in open(f)]
D = collections.defaultdict(dict)
def put(name, o, value):
    D[name][(o['f'], o['r'], o['v'])] = value
for o in rows:
    if o['op'] == 'up':
        put('start ms, ' + ('cache saved' if o['cached'] > 1000 else 'no cache'), o, o['start'])
        put('start CPU ms, ' + ('cache saved' if o['cached'] > 1000 else 'no cache'), o, o['startCpu'])
    elif 'server' in o:
        put(f"server MB, {o['op']}", o, o['server']['Private_Dirty'])
        put(f"daemon MB, {o['op']}", o, o['daemon']['Private_Dirty'])
    elif o['op'] == 'step':
        put(f"ms, {o['what']}", o, o['ms'])
    elif o['op'] == 'first':
        put(f"ms, {o['method']} call {o['n']}", o, o['ms'])
        if o.get('refused') and o['n'] == 1 and o['v'] == 'main':
            print('refused', o['method'], o['refused'][:120])
arms = [a for a in ('same', 'one', 'split', 'trim', 'both') if any(k[2] == a for d in D.values() for k in d)]
for name, d in D.items():
    base = {k[:2]: x for k, x in d.items() if k[2] == 'main'}
    if not base:
        continue
    print(f'{name:42s} main {st.median(base.values()):7.1f}', end='')
    for a in arms:
        q = [d[(*k, a)] - b for k, b in base.items() if (*k, a) in d]
        if len(q) > 1:
            h = t(len(q) - 1) * st.stdev(q) / len(q) ** .5
            print(f' | {a} {st.mean(q):+7.1f} ±{h:5.1f}', end='')
        elif q:
            print(f' | {a} {q[0]:+7.1f}       ', end='')
    print()
