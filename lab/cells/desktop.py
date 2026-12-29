# LAB ONLY. Applies lab/cells/MERGE-DESKTOP.md; judge.py and its verdicts stay as they are.
#   desktop.py <platform> <rows.json: judge.py's final --todo list> <first-stage result.json>... [--trace <traced result.json>...]
import json, statistics as st, sys

T1, T2, LIMIT, OFFSET = 1.895, 2.365, 2, .75  # 8 jobs
A = sys.argv[1:]
cut = A.index('--trace') if '--trace' in A else len(A)
platform, clock = A[0], 1 if 'windows' in A[0] else 0
J, TRACED = [json.load(open(f)) for f in A[2:cut]], [json.load(open(f)) for f in A[cut + 1:]]
assert len(J) == 8 and len(TRACED) in (0, 8), (len(J), len(TRACED))
over = [op for t, op, v in json.load(open(A[1])) if t == 'page' and not op.startswith('memory') and v in ('WORSE', 'NOT SHOWN')]


def trimmed(x):
    x = sorted(x)
    k = len(x) // 5
    return st.mean(x[k:len(x) - k])


def ends(x, t=T2):
    h = t * st.stdev(x) / len(x) ** .5
    return st.mean(x) - h, st.mean(x) + h


def jobs(runtime, arm, value, relative):
    """One trimmed mean per job of the paired difference from main."""
    out = []
    for j in J:
        c = {(x['r'], x['arm']): [value(p) for p in x['passes']] for x in j if x['mode'] == 'cpu' and x['runtime'] == runtime}
        d = lambda p, q: 200 * (p - q) / (p + q) if relative else p - q
        out.append(trimmed([trimmed([d(p, q) for p, q in zip(c[r, arm], c[r, 'base'])]) for r in sorted({r for r, _ in c})]))
    return out


def collections(arm):
    """Per job: row -> collections per counted pass, and their milliseconds."""
    out = []
    for j in TRACED:
        N, MS, passes = {}, {}, 0
        for x in (x for x in j if x['arm'] == arm):
            ops, rows = list(x['passes'][0]), x['trace']['rows']
            n = len(ops)
            assert len(rows) == 18 * n
            rows, passes = rows[6 * n:], passes + 12
            for at, ms, _ in x['trace']['gcs']:
                if rows[0][0] <= at <= rows[-1][1]:
                    op = next((ops[i % n] for i, (a, b) in enumerate(rows) if a <= at <= b), 'between rows')
                    N[op], MS[op] = N.get(op, 0) + 1, MS.get(op, 0) + ms
        out.append({op: (N.get(op, 0) / passes, MS.get(op, 0) / passes) for op in ops + ['between rows']})
    return out


whole = lambda p: sum(v[clock] for v in p.values())
level = st.median(whole(p) for j in J for x in j if x['mode'] == 'cpu' and x['runtime'] == 'page' and x['arm'] == 'base' for p in x['passes'])
extra = 0
if TRACED:
    base, fix, same = collections('base'), collections('fix'), collections('same')
    moved = {op: [f[op][0] - b[op][0] for f, b in zip(fix, base)] for op in base[0]}
    extra = 100 * max(0, st.mean(f['between rows'][1] - b['between rows'][1] for f, b in zip(fix, base))) / level
    for op in moved:
        print(f"  collections per pass, {op:14} main {st.mean(b[op][0] for b in base):.2f}  copy {st.mean(b[op][0] for b in same):.2f}  PR {st.mean(b[op][0] for b in fix):.2f}  change [{ends(moved[op])[0]:+.2f}, {ends(moved[op])[1]:+.2f}]")
S, C = jobs('page', 'fix', whole, True), jobs('page', 'same', whole, True)
low, high = ends(S)
one = high + extra < LIMIT and max(map(abs, ends(C, T1))) < LIMIT
print(f'{platform} point 1, all desktop rows ({level:.0f} ms per pass): PR {st.mean(S):+.2f}% [{low:+.2f}, {high:+.2f}], collections between rows +{extra:.2f}%, copy of main {st.mean(C):+.2f}%:', 'met' if one else 'NOT MET')
if over and not TRACED:
    print('point 2 needs the traced run for:', over)
elif over:
    ms = {op: st.mean(jobs('page', 'fix', lambda p: p[op][clock], False)) for op in moved if op != 'between rows'}
    gains = {op: -ms[op] for op in ms if op not in over and ms[op] < 0 and ends(moved[op])[1] < 0}
    rise = sum(max(0, ms[op]) for op in over)
    enough = sum(gains.values()) >= OFFSET * rise
    print(f'point 2: rows over the limit rose {rise:.2f} ms together, rows that lost collections gained', {k: round(v, 2) for k, v in gains.items()}, 'enough' if enough else 'NOT ENOUGH')
    for op in over:
        ok = one and enough and ms[op] > 0 and ends(moved[op])[0] > 0
        print(f'  {op} ({ms[op]:+.2f} ms):', 'does not block' if ok else 'BLOCKS')
print('Information only, whole pass of the other programs:')
for t in ('bun', 'node', 'nodeFast'):
    for a in ('same', 'fix'):
        x = jobs(t, a, whole, True)
        print(f'  {t:8} {a:5} {st.mean(x):+.2f}% [{ends(x)[0]:+.2f}, {ends(x)[1]:+.2f}]')
