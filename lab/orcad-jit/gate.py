# LAB ONLY. python3 gate.py <file.jsonl>...   applies RULE.md
import json, random, sys, statistics as st
rows = [json.loads(l) for f in sys.argv[1:] for l in open(f)]; random.seed(7); N = 4000
med = lambda v: (lambda l: st.median(l) if l else float('nan'))(list(v))
ROWS = [('typingFlood', 'p50', 5, 0), ('typingFlood', 'p95', 10, .10), ('ctrlC', 'p50', 5, 0), ('ctrlC', 'p95', 10, .10), ('bulk', 'p50', 0, .05), ('colour', 'p50', 0, .05), ('typingQuiet', 'p50', None, 0), ('typingQuiet', 'p95', None, 0)]
arms = [a for a in ('jit', 'aot', 'aotsmol') if any(r['v'] == a for r in rows)]; A = ['nodeA', 'nodeB'] + arms
D = {}; errs = {}
for r in rows:
    if 'err' in r: errs.setdefault(r['v'], []).append((r['job'], r['r'], r['op'], r['err'][:90]))
    else: D.setdefault(r['op'], {}).setdefault((r['job'], r['r']), {})[r['v']] = r['a']
def q(a, f): a = sorted(a); return a[min(len(a) - 1, int(len(a) * f))]
def stat(rs, kind, x, y):  # x minus y; each a list of arms averaged
    if kind == 'p50': return st.median(st.mean(st.median(r[a]) for a in x) - st.mean(st.median(r[a]) for a in y) for r in rs)
    p = lambda arms: st.mean(q([v for r in rs for v in r[a]], .95) for a in arms); return p(x) - p(y)
print('jobs', sorted({r['job'] for r in rows}), 'errors', {k: len(v) for k, v in errs.items()}); [print('  ', k, e) for k, v in errs.items() for e in v[:3]]
ok = {a: True for a in arms}; resolved = True; out = []
for op, kind, m, pct in ROWS:
    rs = {k: v for k, v in D.get(op, {}).items() if all(a in v for a in A)}
    if len(rs) < 5: print(op, 'too few rounds', len(rs)); resolved = False; continue
    by = {}; [by.setdefault(k[0], []).append(v) for k, v in rs.items()]; allr = [v for g in by.values() for v in g]
    meds = {a: (st.median(st.median(r[a]) for r in allr) if kind == 'p50' else q([v for r in allr for v in r[a]], .95)) for a in A}
    rng = {a: (q([v for r in allr for v in r[a]], .05), q([v for r in allr for v in r[a]], .95)) for a in A}
    base = (meds['nodeA'] + meds['nodeB']) / 2; margin = None if m is None else max(m, pct * base); floor = .01 * base if op in ('bulk', 'colour') else 1
    draws = [[random.choice(g) for g in by.values() for _ in g] for _ in range(N if kind == 'p50' else 600)]
    def ci(x, y): b = sorted(stat(d, kind, x, y) for d in draws); return stat(allr, kind, x, y), b[int(.025 * len(b))], b[int(.975 * len(b)) - 1]
    d, lo, hi = ci(['nodeB'], ['nodeA']); good = margin is None or (lo <= 0 <= hi and max(-lo, hi) <= margin); resolved &= good
    out.append((op, kind, len(allr), margin, meds, rng, ('A/A', d, lo, hi, '-' if margin is None else 'agree' if good else 'NOT RESOLVED')))
    for a in arms:
        d, lo, hi = ci([a], ['nodeA', 'nodeB']); p = margin is None or (hi <= margin and lo <= floor); ok[a] &= p
        out.append((op, kind, len(allr), margin, meds, rng, (a, d, lo, hi, ('slower' if lo > floor else '-') if margin is None else 'pass' if p else 'FAIL (slower)' if lo > floor else 'NOT PROVEN')))
out.sort(key=lambda o: not (o[6][0] != 'A/A' and o[6][1] > 0))
print(f"{'row':17}{'arm':9}{'rounds':>6} {'Node A/B':>17} {'arm':>8}  {'diff [95%]':28}{'margin':>8}  verdict")
for op, kind, n, m, meds, rng, (a, d, lo, hi, v) in out:
    print(f"{op + ' ' + kind:17}{a:9}{n:6} {meds['nodeA']:8.1f}/{meds['nodeB']:<8.1f} {meds.get(a, float('nan')):8.1f}  {f'{d:+.2f} [{lo:+.2f}, {hi:+.2f}]':28}{'' if m is None else f'{m:.1f}':>8}  {v}" + ('' if a == 'A/A' else f"   5-95%: {rng[a][0]:.1f}-{rng[a][1]:.1f}, Node {rng['nodeA'][0]:.1f}-{rng['nodeA'][1]:.1f}"))
for a in arms:
    extra = len(errs.get(a, [])) - max(len(errs.get(n, [])) for n in ('nodeA', 'nodeB'))
    if extra > 0: ok[a] = False
    print(a, 'PASS' if ok[a] and resolved else 'DOES NOT PASS', f'(extra failed operations: {max(0, extra)})')
print('identical arms', 'agree on every row' if resolved else 'do NOT resolve every row')
for op in ('typingFlood', 'ctrlC', 'bulk'): print(op, 'CPU ms server/daemon', {a: (med(r['cpu'] for r in rows if r['op'] == op and r['v'] == a), med(r['dcpu'] for r in rows if r['op'] == op and r['v'] == a)) for a in A})
print('server private MB', {a: round(med(r['pd'] for r in rows if r['v'] == a and 'pd' in r) / 1000) for a in A})
