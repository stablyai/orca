# LAB ONLY. Applies lab/trim/RULE.md.   python3 -I judge.py [--shape] <speed> <rest> <busy> <jobs> <result.jsonl>...
import json, math, statistics as st, sys

shape = sys.argv[1] == '--shape'
a = sys.argv[1 + shape:]
speed, rest, busy, jobs, files = int(a[0]), int(a[1]), int(a[2]), int(a[3]), a[4:]
T = {5: 2.015}.get(jobs - 1, 6.314)
T2 = {5: 2.571}.get(jobs - 1, 12.706)
V = ('rel', 'same', 'main', 'fix')
S, R, B = range(speed), range(speed, speed + rest), [speed + rest]
need = [(op, r, n) for op, n in (('up', 0), ('idle', 0), ('output50', 1), ('typingFlood', 80), ('memory12', 0)) for r in S]
need += [(op, r, 0) for op in ('up', 'idle', 'rested', 'memory300') for r in R]
need += [(f'busy{m}', r, 0) for r in B for m in range(1, busy + 1)]
J, bad = [], [] if len(files) == jobs else [f'{len(files)} jobs']
for f in files:
    rows = [json.loads(l) for l in open(f)]
    bad += [f'{f[-24:]} {x["err"]}' for x in rows if 'err' in x]
    d = {(x['op'] + str(x.get('after', '')), x['r'], x.get('v')): x for x in rows if 'r' in x}
    bad += [f'{f[-24:]} {op} {r} {v}' for op, r, n in need for v in V if (op, r, v) not in d or n and len(d[op, r, v].get('a', [])) != n]
    J.append(d)
print('\n'.join(bad[:15]) or 'COMPLETE')
if bad or shape:
    sys.exit(bool(bad))
who = lambda w: lambda x: x[w]['Private_Dirty']
first, later = [r for r in S if r % 2 == 0], [r for r in S if r % 2]
ROWS = [
    ('typing beside a flood, ms', 'typingFlood', S, lambda x: st.median(x['a']), 'ms'),
    ('50 MB output, ms', 'output50', S, lambda x: x['a'][0], 'pct2'),
    ('first start, ms', 'up', first, lambda x: x['start'], 'pct3'),
    ('later start, ms', 'up', later, lambda x: x['start'], 'pct3'),
    ('server processor time for 50 MB', 'output50', S, lambda x: x['cpu'], None),
    ('daemon processor time for 50 MB', 'output50', S, lambda x: x['dcpu'], None),
]
for w in ('server', 'daemon'):
    ROWS += [
        (f'{w} MB, 8 s after first start', 'idle', first, who(w), 'mem'),
        (f'{w} MB, 8 s after later start', 'idle', later, who(w), 'mem'),
        (f'{w} MB, 5 quiet minutes', 'rested', R, who(w), 'mem'),
        (f'{w} MB, after work', 'memory12', S, who(w), 'mem'),
        (f'{w} MB, work + 5 quiet minutes', 'memory300', R, who(w), 'mem'),
    ] + [(f'{w} MB, busy for {m} minutes', f'busy{m}', B, who(w), 'mem') for m in (5, 10, 15) if m <= busy]
passed = True
for name, op, rounds, f, kind in ROWS:
    level = {v: st.mean(st.median(f(d[op, r, v]) for r in rounds) for d in J) for v in V}
    rel = (kind or 'pct').startswith('pct')
    def stat(v, base):
        x = [st.median(100 * (f(d[op, r, v]) / f(d[op, r, base]) - 1) if rel else f(d[op, r, v]) - f(d[op, r, base]) for r in rounds) for d in J]
        e = st.stdev(x) / math.sqrt(jobs)
        return st.mean(x), T * e, T2 * e
    limit = {'ms': 1, 'pct2': 2, 'pct3': 3, None: None}.get(kind, max(2, level['rel'] * .02))
    (c, ch, _), (m, h, _), (g, _, g2) = stat('same', 'rel'), stat('fix', 'rel'), stat('fix', 'main')
    u = '%' if rel else ''
    if limit is None:
        verdict = 'reported'
    else:
        verdict = 'no answer' if abs(c) + ch >= limit else 'pass' if m + h < limit else 'NOT PASSED'
        passed &= verdict == 'pass'
    print(f"  {name:38} rel {level['rel']:7.1f} main {level['main']:7.1f} fix {level['fix']:7.1f} | fix-rel {m:+.2f}{u} at most {m + h:+.2f} (limit {'-' if limit is None else f'+{limit:.1f}'}) control {c:+.2f}{u} {verdict} | fix-main {g:+.2f}{u} [{g - g2:+.2f}, {g + g2:+.2f}]")
print('GROUP PASSES' if passed else 'GROUP DOES NOT PASS')
