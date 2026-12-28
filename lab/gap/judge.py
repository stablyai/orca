# LAB ONLY. judge.py [--shape] <rounds> <jobs> <files..>   see RULE.md
import json, sys, statistics as st
a = sys.argv[1:]; shape = a[0] == '--shape'; a = a[1:] if shape else a
R, J, files = int(a[0]), int(a[1]), a[2:]
T = {2: 12.706, 3: 4.303, 4: 3.182, 5: 2.776, 6: 2.571}
ORDER = ['relpub', 'rel', 'same', 'p100', 'p281', 'p282', 'p282f', 'p282fh', 'p716f', 'p731f', 'p732f', 'p1147f', 'mainold', 'mainh', 'main']
EXTRA = [('mainold', 'main')]
OPS = ['output50', 'output50b', 'output50c']
bad, jobs, arms = [], [], None
for f in files:
    rows = [json.loads(l) for l in open(f)]
    d = {}
    for x in rows:
        if x.get('err'): bad.append(f'{f}: {x["op"]} {x["v"]} {x["err"][:100]}')
        elif x['op'] in OPS: d.setdefault((x['r'], x['op']), {})[x['v']] = x
    seen = {v for q in d.values() for v in q}; arms = arms or seen
    if seen != arms: bad.append(f'{f}: arms differ')
    if len(d) != 3 * R: bad.append(f'{f}: {len(d)} of {3 * R} measurements')
    bad += [f'{f}: {k} has {len(q)} arms' for k, q in d.items() if q.keys() != arms]
    jobs.append(d)
if len(files) != J: bad.append(f'{len(files)} of {J} jobs')
print('INCOMPLETE: no answer\n' + '\n'.join(bad[:20]) if bad else 'COMPLETE')
if shape or bad: sys.exit(bool(bad))
get = {'daemon CPU': lambda x: x['dcpu'], 'server CPU': lambda x: x['cpu'], 'elapsed': lambda x: x['a'][0]}
def diff(a, b, g):
    per = []
    for d in jobs:
        rounds = [100 * (sum(g(d[r, o][a]) for o in OPS) / sum(g(d[r, o][b]) for o in OPS) - 1) for r in range(R)]
        per.append(st.median(rounds))
    m, h = st.mean(per), T[J] * st.stdev(per) / J ** .5
    return m, m - h, m + h
arms = [v for v in ORDER if v in arms] + sorted(arms - set(ORDER))
for name, g in get.items():
    base = st.mean(st.median(sum(g(d[r, o]['rel']) for o in OPS) for r in range(R)) for d in jobs)
    m, lo, hi = diff('same', 'rel', g); ok = max(-lo, hi) <= 1
    print(f'{name}: v1.4.324 {base / 3:.0f} ms per 50 MB; control {m:+.2f}% [{lo:+.2f}, {hi:+.2f}] {"ok" if ok else "NO ANSWER"}')
    for v in arms:
        if v in ('rel', 'same'): continue
        m, lo, hi = diff(v, 'rel', g); print(f'  {v:7} against v1.4.324 {m:+.2f}% [{lo:+.2f}, {hi:+.2f}]')
    chain = [v for v in arms if v not in ('same', 'relpub')]
    for a, b in [*zip(chain, chain[1:]), *(e for e in EXTRA if set(e) <= set(arms))]:
        m, lo, hi = diff(b, a, g); print(f'  step {a:7}-> {b:7} {m:+.2f}% [{lo:+.2f}, {hi:+.2f}] {"SUSPECT" if ok and abs(m) >= .5 and lo * hi > 0 else ""}')
