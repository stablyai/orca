"""L3 of rule.txt: judge.py <dir with linux-numbers-N folders>"""
import glob, json, os, statistics as st, sys
FLOOR = dict(start=100, new=50, idle50=3, idle95=3, busy50=3, busy95=3, output=100, memidle=5, memafter=5)
p95 = lambda a: sorted(a)[int(len(a) * .95)]
miss, good, frz = {}, {}, dict(node=[0, 0], bun=[0, 0])
for job in sorted(glob.glob(sys.argv[1] + '/linux-numbers-*')):
    v = {'node': [], 'bun': []}
    for d in sorted(glob.glob(job + '/*'), key=lambda d: int(os.path.basename(d).split('-')[0])):
        r = json.load(open(d + '/results.json'))
        n = {x['step'].split(':')[0]: x for x in r['results']}
        bad = [x['step'] for x in r['results'] if not x['ok']]
        g = lambda k: next(x['notes'] for s, x in n.items() if s.startswith(k))
        o = dict(start=st.median(g('starts')['usable']), new=st.median(g('new term')['ms']), idle50=st.median(g('typing, idle')['keys']), idle95=p95(g('typing, idle')['keys']),
                 busy50=st.median(g('typing beside')['keys']), busy95=p95(g('typing beside')['keys']), output=st.median(g('output')['ms']), memidle=g('memory, idle')['total'], memafter=g('memory, 60')['total'])
        frz[r['arm']][0] += g('output')['freezes']; frz[r['arm']][1] += len(g('output')['ms']) + g('output')['freezes']
        v[r['arm']].append(o)
        if bad: print(os.path.basename(job), os.path.basename(d), 'FAILED STEPS', bad)
    print(os.path.basename(job), {a: len(x) for a, x in v.items()})
    for k, f in FLOOR.items():
        a, b = [x[k] for x in v['node']], [x[k] for x in v['bun']]
        A, B = st.mean(a), st.mean(b); noise = abs(a[0] - a[-1]) / A
        s = 'inconclusive' if noise > .2 else 'MISS' if B > A * 1.1 and B - A > f else 'ok'
        good[k] = good.get(k, 0) + (s != 'inconclusive'); miss[k] = miss.get(k, 0) + (s == 'MISS')
        print(f'  {k:9} node {A:8.1f} bun {B:8.1f} {100*(B/A-1):+6.1f}% noise {100*noise:4.0f}% {s}')
print('freezes', frz)
for k in FLOOR: print(f'{k:9} conclusive {good[k]} misses {miss[k]} ->', 'FAIL' if miss[k] else 'pass' if good[k] >= 4 else 'UNPROVEN')
