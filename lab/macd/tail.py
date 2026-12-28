# rule2.txt part B: python3 -I tail.py <results.txt of each runner>...
import json, random, sys, math
random.seed(20261227)
def q(v, p):
    v = sorted(v); k = (len(v) - 1) * p; f = int(k)
    return v[f] + (v[min(f + 1, len(v) - 1)] - v[f]) * (k - f)
runs = []
for path in sys.argv[1:]:
    rounds = {}
    for l in open(path):
        if '[tail] ' in l:
            r = json.loads(l.split('[tail] ')[1]); rounds.setdefault(r['round'], {})[r['name']] = r
    runs.append([r for r in rounds.values() if len(r) == 3])
    print(path, len(runs[-1]), 'rounds')
def ratio(sample, kind, a, b, p):
    s = 0
    for rounds in sample:
        s += math.log(q([x[0] for r in rounds for x in r[a][kind]], p) / q([x[0] for r in rounds for x in r[b][kind]], p))
    return math.exp(s / len(sample))
for kind in [k for k in ('plain8MB', 'coloured8MB') if runs[0][0]['node'].get(k)]:
    for p in (.5, .95):
        for a, b in (('node2', 'node'), ('bun', 'node')):
            d = sorted(ratio([[random.choice(r) for _ in r] for r in runs], kind, a, b, p) for _ in range(10000))
            print(f'{kind} p{int(p*100)} {a}/{b}: {ratio(runs, kind, a, b, p):.3f} [{d[250]:.3f}, {d[9749]:.3f}]')
    for i, rounds in enumerate(runs):
        for n in ('node', 'node2', 'bun'):
            v = [x for r in rounds for x in r[n][kind]]
            print(f"  runner {i} {n:5} n={len(v)} ms p50 {q([x[0] for x in v],.5):.0f} p95 {q([x[0] for x in v],.95):.0f} max {max(x[0] for x in v)}; daemon CPU ms p50 {q([x[1] for x in v],.5):.0f} p95 {q([x[1] for x in v],.95):.0f}; load p50 {q([x[2] for x in v],.5):.1f}")
