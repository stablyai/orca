import glob, json, os, statistics as s, sys
T = {2: 12.706, 3: 4.303, 4: 3.182, 5: 2.776, 6: 2.571, 7: 2.447, 8: 2.365}
root = sys.argv[1]
def load(n):
    out = {}
    for f in sorted(glob.glob(f'{root}/*/{n}.json')): out[f.split('/')[-2]] = json.load(open(f))
    return out
def ci(d):
    if len(d) < 2: return s.mean(d), float('-inf'), float('inf')
    h = T[len(d)] * s.stdev(d) / len(d) ** .5
    return s.mean(d), s.mean(d) - h, s.mean(d) + h
q95 = lambda a: sorted(a)[min(len(a) - 1, int(len(a) * .95))]
# memory
M = load('memory'); WANT = int(sys.argv[2]) if len(sys.argv) > 2 else 4
if M:
    print('##### MEMORY, MB'); every = []
    for n in (0, 1, 5, 20):
        for when in ('after start', 'after 30 min', '5 min after 100 MB or more of output'):
            runs = []
            for d in M.values():
                r = {x['arm']: x for x in d['memory'] if x['terminals'] == n and x['when'] == when}
                if set(r) == {'node', 'node2', 'bun'}: runs.append(r)
            if not runs:
                if n or 'output' not in when: print(n, when, 'NO DATA')
                if when == 'after 30 min': every.append('UNANSWERED')
                continue
            res = {}
            for part in ('service', 'daemon'):
                for k in ('privateWs', 'sharedWs', 'commit'):
                    v = [{a: r[a][part][k] for a in r} for r in runs]; m, lo, hi = ci([x['bun'] - (x['node'] + x['node2']) / 2 for x in v])
                    noise = s.mean(abs(x['node'] - x['node2']) for x in v); res[part, k] = (m, lo, hi, noise)
                    print(f'{n:3} terminals {when[:14]:15}{part:8}{k:10}' + ' '.join(f"{a} {s.mean(x[a] for x in v):6.1f}" for a in ('node', 'node2', 'bun')) + f'  diff {m:+6.1f} [{lo:+.1f}, {hi:+.1f}] control {noise:.1f}')
            if when == 'after 30 min':
                p, c = res['service', 'privateWs'], res['service', 'commit']; lim = max(5, c[3])
                w = 'UNANSWERED' if len(runs) < WANT else 'PASS' if p[2] < -5 and c[0] <= lim else 'FAIL' if p[1] > 0 or c[1] > lim else 'NO CLEAR SAVING'
                every.append(w); print(f'  => {n} terminals: {w} ({len(runs)} runners)')
    print('MEMORY', 'PASS' if every and all(w == 'PASS' for w in every) else 'NOT PASSED', every)
# start
S = load('start')
PARTS = ('beforeSpawn', 'bunHash', 'bunCopy', 'hostFiles', 'spawnToReady', 'readyToPrompt', 'asked')
for on in (True, False):
    runs = {k: d['start'] for k, d in S.items() if d['start'] and d['start'][0]['defender'] == on}
    if not runs: continue
    print(f"\n##### START, Defender {'on' if on else 'off'}, ms")
    for step in ('new profile', 'next start', 'after a restart'):
        ws = []
        for name, rows in runs.items():
            by = {}
            for i, r in enumerate(rows): r['i'] = i
            for a in ('node', 'node2', 'bun', 'bunonce'):
                g, rounds = {}, []
                for r in [r for r in rows if r['arm'] == a]:
                    if r['step'] == 'new profile': rounds.append([])
                    if r['step'] == step and rounds: rounds[-1].append(r)
                by[a] = [{k: s.mean(x[k] for x in g) for k in PARTS + ('total', 'second')} for g in rounds if g]
            N = min(len(by[a]) for a in ('node', 'node2', 'bun'))
            if not N: print(name, step, 'NO DATA'); ws.append('UNANSWERED'); continue
            mid = lambda a, k: s.median(x[k] for x in by[a]) if by[a] else float('nan')
            d = {k: s.median(by['bun'][i][k] - (by['node'][i][k] + by['node2'][i][k]) / 2 for i in range(N)) for k in PARTS + ('total',)}
            c = s.median(by['node'][i]['total'] - by['node2'][i]['total'] for i in range(N)); node = (mid('node', 'total') + mid('node2', 'total')) / 2; lim = max(100, .03 * node)
            w = 'UNANSWERED' if abs(c) > lim else 'SLOWER' if d['total'] > lim else 'pass'
            ws.append(w)
            print(f"{name:10}{step:16} rounds {N}  node {mid('node','total'):.0f} node2 {mid('node2','total'):.0f} bun {mid('bun','total'):.0f} once {mid('bunonce','total'):.0f}  diff {d['total']:+.0f} limit {lim:.0f} control {c:+.0f} {w}")
            print('      diff by step: ' + ', '.join(f'{k} {d[k]:+.0f}' for k in PARTS) + f" | medians bun: " + ', '.join(f"{k} {mid('bun', k):.0f}" for k in PARTS) + ' | node: ' + ', '.join(f"{k} {mid('node', k):.0f}" for k in PARTS))
            if by['bunonce'] and step != 'new profile':
                n2 = min(N, len(by['bunonce'])); o = s.median(by['bunonce'][i]['total'] - (by['node'][i]['total'] + by['node2'][i]['total']) / 2 for i in range(n2))
                print(f"      hash once: diff to node {o:+.0f}" + (f", removes {100 * (d['total'] - o) / d['total']:.0f} %" if d['total'] > 0 else ''))
        print(f"  => {step}: {'SLOWER' if 'SLOWER' in ws else 'UNANSWERED' if 'UNANSWERED' in ws or len(ws) < 2 else 'pass'}")
# typing
Y = load('typing')
if Y:
    print('\n##### TYPING, ms')
    R = [r for d in Y.values() for r in d['typing']]
    for what in ('idle', 'beside 3 MB/s', 'beside 10 MB/s'):
        v = {a: [r for r in R if r['arm'] == a and r['what'] == what] for a in ('node', 'node2', 'bun')}
        if not all(v.values()): print(what, 'NO DATA'); continue
        rate = {a: s.mean(r.get('rate', 0) for r in v[a]) for a in v}
        for n, f in (('p50', s.median), ('p95', q95)):
            m = {a: s.mean(f(r['ms']) for r in v[a]) for a in v}; node = (m['node'] + m['node2']) / 2; lim = max(3, .1 * node); d = m['bun'] - node; c = abs(m['node'] - m['node2'])
            w = 'UNANSWERED' if c > lim or min(map(len, v.values())) < 6 else 'SLOWER' if d > lim and d > c else 'pass'
            if rate['node'] and abs(rate['bun'] / ((rate['node'] + rate['node2']) / 2) - 1) > .1: w += ' (rates differ)'
            print(f"{what:16}{n} node {m['node']:.1f} node2 {m['node2']:.1f} bun {m['bun']:.1f} diff {d:+.1f} limit {lim:.1f} control {c:.1f} rate {({a: round(x, 1) for a, x in rate.items()})} sessions {[len(x) for x in v.values()]} {w}")
for n in ('disk',):
    for k, d in load(n).items():
        for kind, rows in d.items():
            for r in rows: print(kind, json.dumps(r)[:1500])
