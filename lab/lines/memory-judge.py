# LAB ONLY. Applies part C of RULE.md.   memory-judge.py --size <pilot.jsonl>... | --shape <arch> <result.jsonl>... | --judge <arch> <result.jsonl>...
import json, math, random, statistics as st, sys

JOBS, ROUNDS, AFTER, T1, T2 = 8, 30, 12, 1.895, 2.365
LIMIT, RISE = 3, 0.7
ROWS = [('total', 'Pss'), ('daemon', 'Private_Dirty'), ('server', 'Private_Dirty')]
REPORT = [(p, f) for p in ('daemon', 'server') for f in ('Pss', 'Pss_Anon', 'Private_Clean', 'Shared_Clean', 'Shared_Dirty')]


def value(x, part, field):
    return x['daemon'][field] + x['server'][field] if part == 'total' else x[part][field]


def verdict(part, fix, same):
    """fix and same: one difference in % per job."""
    m, h1, h2 = st.mean(fix), *(t * st.stdev(fix) / math.sqrt(JOBS) for t in (T1, T2))
    c, k = st.mean(same), T1 * st.stdev(same) / math.sqrt(JOBS)
    if c + k >= LIMIT or c - k <= -LIMIT:
        return 'NO ANSWER, control too noisy'
    if m + h1 >= LIMIT:
        return 'MISSED, not shown to stay under the limit'
    if part != 'total' and m >= RISE and m - h2 > 0:
        return 'MISSED, clear rise'
    return 'passed'


def size():
    random.seed(1)
    pools = {}
    for f in sys.argv[2:]:
        at = {(x['v'][0], x['r'], x['v'][2:]): x for x in map(json.loads, open(f)) if x['op'] == 'memory' and x['after'] == AFTER}
        arch = 'arm64' if 'arm64' in f else 'x64'
        for k in 'nb':
            for part, field in ROWS:
                level = st.mean(value(x, part, field) for (q, _, _), x in at.items() if q == k)
                R = {r for q, r, _ in at if q == k}
                pools.setdefault((arch, k, part), []).append([100 * (value(at[k, r, a], part, field) - value(at[k, r, b], part, field)) / level for r in R for a, b in (('same', 'base'), ('third', 'base'), ('third', 'same'))])
    total = 0
    for (arch, k, part), P in pools.items():
        def draw(rise=0):
            # Every job is one of the pilot machines; rounds are drawn from it with a random sign, and machines differ by a further 0.3%.
            out = []
            for _ in range(JOBS):
                p = random.choice(P)
                out.append(st.median(random.choice(p) * random.choice((1, -1)) for _ in range(ROUNDS)) + random.gauss(0, .3) + rise)
            return out
        n = 2000
        miss = sum(verdict(part, draw(), draw()) != 'passed' for _ in range(n)) / n
        total += miss
        print(f'{arch:6}{k} {part:7} identical builds miss {100 * miss:5.2f}%', '' if part == 'total' else '   a real rise is caught: ' + ', '.join(f"+{q}% in {100 * sum(verdict(part, draw(q), draw()) != 'passed' for _ in range(n)) / n:.0f}%" for q in (1, 1.5, 2)))
    print(f'all rows together: at most {100 * total:.1f}%')


def judge(shape):
    arch, files = sys.argv[2], sys.argv[3:]
    J = [[json.loads(l) for l in open(f)] for f in files]
    bad = [] if len(J) == JOBS else [f'{len(J)} jobs']
    data = []
    arms = [f'{k}-{s}' for k in 'nb' for s in ('base', 'same', 'fix')]
    for n, rows in enumerate(J):
        bad += [f"job {n}: {x['err']}" for x in rows if 'err' in x]
        at = {(x['r'], x['v']): x for x in rows if x['op'] == 'memory' and x['after'] == AFTER}
        up = {(x['r'], x['v']): x for x in rows if x['op'] == 'up'}
        bad += [f'job {n} round {r} {v}' for r in range(ROUNDS) for v in arms if (r, v) not in at or (r, v) not in up]
        code = {v: {x['code'] for (_, w), x in up.items() if w == v} for v in arms}
        if len({x['host'] for x in up.values()}) != 1 or any(code[k + '-base'] != code[k + '-same'] or code[k + '-base'] == code[k + '-fix'] for k in 'nb'):
            bad.append(f'job {n}: wrong programs')
        data.append(at)
    print('\n'.join(bad[:15]) or 'COMPLETE AND VALID')
    if bad or shape:
        print('=> no answer' if bad else '')
        sys.exit(bool(bad))
    good = True
    for k, name in (('n', 'Node'), ('b', 'Bun')):
        for part, field in ROWS + REPORT:
            base = [st.median(value(d[r, k + '-base'], part, field) for r in range(ROUNDS)) for d in data]
            diff = {s: [st.median(value(d[r, f'{k}-{s}'], part, field) - value(d[r, k + '-base'], part, field) for r in range(ROUNDS)) for d in data] for s in ('fix', 'same')}
            if (part, field) in ROWS:
                p = {s: [100 * q / b for q, b in zip(diff[s], base)] for s in diff}
                h1, h2 = (t * st.stdev(p['fix']) / math.sqrt(JOBS) for t in (T1, T2))
                m, v = st.mean(p['fix']), verdict(part, p['fix'], p['same'])
                good &= v == 'passed'
                print(f"{arch} {name} {part} {field} {st.mean(base):.1f} MB: fix {m:+.2f}% [{m - h2:+.2f}, {m + h2:+.2f}] (at most {m + h1:+.2f}, limit +{LIMIT}) {st.mean(diff['fix']):+.1f} MB  control {st.mean(p['same']):+.2f}%  per job {[round(q, 1) for q in p['fix']]}  {v}")
            else:
                print(f"    reported: {part} {field} {st.mean(base):.1f} MB: fix {st.mean(diff['fix']):+.2f} MB, control {st.mean(diff['same']):+.2f} MB")
    print(f'=> {arch}:', 'passed' if good else 'NOT PASSED')
    sys.exit(not good)


if sys.argv[1] == '--size':
    size()
else:
    judge(sys.argv[1] == '--shape')
