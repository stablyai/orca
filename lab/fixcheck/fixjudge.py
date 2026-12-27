# LAB ONLY. Applies lab/fixcheck/RULE.md.  python3 -I fixjudge.py <arms> <rows> <rounds> <jobs> [--shape] <result.jsonl>...
import json, math, statistics as st, sys

KEYS = {'typingFlood': 80, 'ctrlC': 10, 'typingQuiet': 20, 'output50': 1, 'warm': 10, 'many': 120}
LIMIT = {('typingQuiet', 'p50'): .3, ('typingFlood', 'p50'): 1, ('ctrlC', 'p50'): 1, ('many', 'p95'): 3, ('output50', '%'): 2}
arms, ops, rounds, jobs = sys.argv[1].split(','), sys.argv[2].split(','), int(sys.argv[3]), int(sys.argv[4])
shape = sys.argv[5] == '--shape'
rows = [json.loads(l) for f in sys.argv[5 + shape:] for l in open(f)]
at, bad = {}, [f"{r['op']} {r['v']}: {r['err']}" for r in rows if 'err' in r]
for r in rows:
    at[r['job'], r.get('r'), r['op'], r.get('v')] = r
J = sorted({r['job'] for r in rows})
if len(J) != jobs:
    bad.append(f'{len(J)} jobs')
for j in J:
    hosts = {v: {at.get((j, r, 'up', v), {}).get('host') for r in range(rounds)} for v in arms}
    if any(len(h) != 1 or None in h for h in hosts.values()) or len({min(h) for h in hosts.values()}) != len(arms):
        bad.append(f'job {j}: hosts {hosts}')
    for r in range(rounds):
        for op in ['warm'] + ops:
            if op == 'many' and r % 3:
                continue
            for v in arms:
                x = at.get((j, r, op, v), {})
                if len(x.get('a', [])) != KEYS[op] or op == 'many' and x.get('count') != 200:
                    bad.append(f'job {j} round {r} {op} {v}: {len(x.get("a", []))} numbers, {x.get("count")} terminals')
                elif op == 'typingFlood' and not x['hcpu'] > 0:
                    bad.append(f'job {j} round {r} {v}: the terminal host used no processor time under the flood')
print('seconds per round', [round(r['ms'] / 1000) for r in rows if r['op'] == 'roundDone'])
print('\n'.join(bad[:15]) or 'COMPLETE AND VALID')
if shape or bad:
    print('' if shape else '=> no answer')
    sys.exit(bool(bad))


def p95(a):
    return sorted(a)[math.floor(.95 * (len(a) - 1))]


def diff(op, kind, x, y):
    out = []
    for j in J:
        P = [(at[j, r, op, x]['a'], at[j, r, op, y]['a']) for r in range(rounds) if (j, r, op, x) in at]
        if kind == 'p95':
            out.append(p95(sum((p for p, _ in P), [])) - p95(sum((q for _, q in P), [])))
        elif kind == '%':
            out.append(100 * st.median(p[0] / q[0] - 1 for p, q in P))
        else:
            out.append(st.median(st.median(p) - st.median(q) for p, q in P))
    m, h = st.mean(out), 3.182 * st.stdev(out) / math.sqrt(len(out))
    return m, m - h, m + h


def level(op, kind, v):
    out = []
    for j in J:
        P = [at[j, r, op, v]['a'] for r in range(rounds) if (j, r, op, v) in at]
        out.append(p95(sum(P, [])) if kind == 'p95' else st.median(st.median(p) for p in P))
    return st.mean(out)


A, B = arms[0], arms[1]
worse = []
for op in ops:
    for kind in ('%',) if op == 'output50' else ('p50', 'p95'):
        d = diff(op, kind, B, A)
        flag = (op, kind) in LIMIT and d[1] > 0 and d[0] >= LIMIT[op, kind]
        worse += [f'{op} {kind}'] * flag
        others = [(B, A)] + [(v, w) for v in arms[2:] for w in (A, B)]
        print(f'{op:12}{kind:4}', '  '.join(f'{v} {level(op, kind, v):.2f}' for v in arms), '  |  ',
              '   '.join('{}-{} {:+.2f} [{:+.2f}, {:+.2f}]'.format(x, y, *diff(op, kind, x, y)) for x, y in others), 'WORSE' if flag else '')
print(f'=> {B} is worse than {A} on: ' + ', '.join(worse) if worse else f'=> {B} helps' if diff('typingFlood', 'p50', B, A)[2] < 0 else '=> not shown')
