# LAB ONLY. python3 gate.py <file.jsonl>...   applies RULE.md
import json, random, sys, statistics as st
rows = [json.loads(l) for f in sys.argv[1:] for l in open(f)]; random.seed(7)
SHARE = .25; PLANNED = 504
NODE = ['nodeA', 'nodeB']; ARMS = ['bun']; A = NODE + ARMS
D, errs, why, first = {}, {}, {}, {}
for r in rows:
    if 'err' in r: errs.setdefault(r['v'], []).append((r['job'], r['r'], r['op'], r['err'][:110])); continue
    k = (r['job'], r['r']); D.setdefault(r['op'], {}).setdefault(k, {})[r['v']] = r['a']
    if 'order' in r: first[(r['op'], k)] = min(NODE, key=r['order'].index)
    if r['op'] in ('output50', 'agent'):
        D.setdefault(r['op'] + ' cpu', {}).setdefault(k, {})[r['v']] = [r['cpu']]
        D.setdefault(r['op'] + ' daemon cpu', {}).setdefault(k, {})[r['v']] = [r['dcpu']]
    if r['op'] == 'typingFlood': D.setdefault('typingFlood cpu', {}).setdefault(k, {})[r['v']] = [r['cpu']]
    if r['op'] in ('idle', 'after'):
        for f in ('rss', 'tree', 'treeRss') + (('peak',) if r['op'] == 'after' else ()): D.setdefault(f"{r['op']} {f}", {}).setdefault(k, {})[r['v']] = [r[f]]
    for i, w in enumerate(r.get('why', [])): why.setdefault(r['v'], {}).setdefault((i % 2, w), 0); why[r['v']][(i % 2, w)] += 1
# name, op, kind, margin (absolute, share of Node), floor (absolute, share), is a control row
ROWS = [('typing in flood p50', 'typingFlood', 'p50', (5, 0), (1, 0), 1), ('typing in flood p95', 'typingFlood', 'p95', (10, .10), (1, 0), 1),
        ('ctrl+c p50', 'ctrlC', 'p50', (5, 0), (1, 0), 1), ('ctrl+c p95', 'ctrlC', 'p95', (10, .10), (1, 0), 1),
        ('50 MB output', 'output50', 'p50', (0, .05), (0, .01), 1), ('colour output', 'colour', 'p50', (0, .05), (0, .01), 1),
        ('agent output', 'agent', 'p50', (0, .05), (0, .01), 1), ('prompt detection', 'detect', 'p50', (25, 0), (5, 0), 1),
        ('50 MB server cpu', 'output50 cpu', 'p50', (0, .05), (0, .01), 0), ('agent server cpu', 'agent cpu', 'p50', (0, .05), (0, .01), 0),
        ('first start', 'startFirst', 'p50', (0, .10), None, 0), ('start again', 'startAgain', 'p50', (0, .10), None, 0),
        *[(f'{o} {n} MB', o + k, 'p50', (0, 0), None, 0) for o in ('idle', 'after') for n, k in (('footprint', ''), ('resident', ' rss'), ('tree footpr.', ' tree'), ('tree resident', ' treeRss'))],
        ('peak footprint MB', 'after peak', 'p50', (0, 0), None, 0),
        ('quiet typing p50', 'typingQuiet', 'p50', None, None, 0), ('quiet typing p95', 'typingQuiet', 'p95', None, None, 0),
        ('flood typing cpu', 'typingFlood cpu', 'p50', None, None, 0), ('50 MB daemon cpu', 'output50 daemon cpu', 'p50', None, None, 0)]
def q(a, f): a = sorted(a); return a[min(len(a) - 1, int(len(a) * f))]
def interval(by, kind, x, y):
    if kind == 'p50':
        ds = {j: [st.mean(st.median(r[a]) for a in x) - st.mean(st.median(r[a]) for a in y) for r in g] for j, g in by.items()}
        f = lambda d: st.median(v for g in d.values() for v in g); draws = 4000
    else:
        ds = by; p = lambda rs, arms: st.mean(q([v for r in rs for v in r[a]], .95) for a in arms); draws = 2000
        f = lambda d: (lambda rs: p(rs, x) - p(rs, y))([r for g in d.values() for r in g])
    b = sorted(f({j: random.choices(g, k=len(g)) for j, g in ds.items()}) for _ in range(draws))
    return f(ds), b[int(.025 * draws)], b[int(.975 * draws) - 1]
control = True; ok = {a: True for a in ARMS}
print('jobs', len({r['job'] for r in rows}), 'rounds', len({(r['job'], r['r']) for r in rows}))
print(f"{'row':21}{'n':>5} {'nodeA':>8} {'nodeB':>8} {'bun':>8}   {'B-A':26}bun-node")
for name, op, kind, m, fl, ctl in ROWS:
    rs = {k: v for k, v in D.get(op, {}).items() if all(a in v for a in A)}
    if len(rs) < 5: print(name, 'too few rounds', len(rs)); control = False; continue
    by = {}; [by.setdefault(k[0], []).append(v) for k, v in rs.items()]; allr = list(rs.values())
    med = {a: st.median(st.median(r[a]) for r in allr) if kind == 'p50' else q([v for r in allr for v in r[a]], .95) for a in A}
    base = (med['nodeA'] + med['nodeB']) / 2
    margin = None if m is None else max(m[0], m[1] * base); floor = None if fl is None else max(fl[0], fl[1] * base)
    s = lambda t: f'{t[0]:+.2f} [{t[1]:+.2f}, {t[2]:+.2f}]'
    aa = interval(by, kind, ['nodeB'], ['nodeA']); note = ''
    if ctl:
        good = max(-aa[1], aa[2]) <= SHARE * margin; control &= good; note = '' if good else ' CONTROL FAILS'
    cells = ''
    for a in ARMS:
        t = interval(by, kind, [a], NODE); v = 'info'
        if m is not None:
            p = t[2] <= (margin * (1 - SHARE) if ctl else margin) and (floor is None or t[1] <= floor); ok[a] &= p; v = 'ok' if p else 'FAIL'
        cells += f"{s(t) + ' ' + v:34}"
    print(f"{name:21}{len(allr):5} " + ' '.join(f'{med[a]:8.1f}' for a in A) + f"   {s(aa):26}{cells}{note}")
for a, e in errs.items(): print('failed', a, len(e), e[:4])
for a in A: print('dialogs', a, {f'{k[0]}:{k[1]}': v for k, v in sorted(why.get(a, {}).items())})
for a in ARMS:
    extra = len(errs.get(a, [])) - max(len(errs.get(n, [])) for n in NODE); same = set(why.get(a, {})) <= set(why.get('nodeA', {})) | set(why.get('nodeB', {}))
    if extra > 0 or not same: ok[a] = False
    print(a, 'passes its rows' if ok[a] else 'DOES NOT PASS', f'(extra failed operations {max(0, extra)}, dialog answers {"same" if same else "DIFFER"})')
starts = {}
for (op, k), f in first.items(): starts.setdefault(op, []).append((k, f))
print('for information, nodeB-nodeA by which Node went first')
for op, l in starts.items():
    d = {n: [st.median(D[op][k]['nodeB']) - st.median(D[op][k]['nodeA']) for k, f in l if f == n and all(a in D[op][k] for a in NODE)] for n in NODE}
    print(f"  {op:12}", ' '.join(f'{n} first: {st.median(v):+.2f} (n {len(v)})' for n, v in d.items() if v))
whole = sum(1 for k in {k for o in D.values() for k in o} if all(set(A) <= set(D.get(op, {}).get(k, {})) for op in {x[1] for x in ROWS}))
if whole < .9 * PLANNED: control = False; print(f'only {whole} whole rounds of {PLANNED}')
print('CONTROL', 'PASSES' if control else 'FAILS')
