# LAB ONLY. Applies lab/lines/RULE.md.
#   judge.py --server <jobs> <rounds> <result.jsonl>... | --server-shape <jobs> <rounds> <file>... | --bench <platform> <jobs> <rounds> <memory rounds> <result.json>... | --simulate
import json, math, random, statistics as st, sys

T = {3: (2.353, 3.182), 5: (2.015, 2.571), 7: (1.895, 2.365)}  # Student's t: one-sided 95%, two-sided 95%
LIMIT = {'time': 2, 'output50': 2, 'typingFlood': 1, 'memory': 1, 'server memory': 3}


def bound(x, limit):
    """Mean, upper bound and whether the upper bound is under the limit."""
    up = st.mean(x) + T[len(x) - 1][0] * st.stdev(x) / math.sqrt(len(x))
    return st.mean(x), up, up < limit


def row(name, unit, fix, same, limit):
    """fix and same: one difference from base per job."""
    m, up, ok = bound(fix, limit)
    control = bound(same, limit)[2] and bound([-q for q in same], limit)[2]
    verdict = 'NO ANSWER, control too noisy' if not control else 'not worse' if ok else 'NOT SHOWN'
    print(f'{name:34} fix {m:+.2f} {unit} (at most {up:+.2f}, limit +{limit})  control {st.mean(same):+.2f}  per job {[round(q, 2) for q in fix]}  {verdict}')
    return control and ok


def simulate():
    random.seed(1)
    for name, jobs, sd, limit in (('time, 4 jobs', 4, .4, 2), ('time, 4 jobs, twice the noise', 4, .8, 2), ('output50 x64, 8 jobs', 8, 1.3, 2), ('output50 arm64, 8 jobs', 8, .8, 2), ('typingFlood x64, 8 jobs', 8, .3, 1), ('typingFlood arm64, 8 jobs', 8, .6, 1), ('typingFlood arm64, 18 rounds', 8, .45, 1), ('output50 x64, 18 rounds', 8, 1, 2), ('server memory, 8 jobs', 8, 1.5, 3)):
        miss = 0
        for _ in range(20000):
            f, s = ([random.gauss(0, sd) for _ in range(jobs)] for _ in 'fs')
            miss += not (bound(f, limit)[2] and bound(s, limit)[2] and bound([-q for q in s], limit)[2])
        print(f'{name:34} spread between jobs {sd}: identical builds miss {100 * miss / 20000:.2f}%')
    for effect in (.6, .9, 1.2):
        hit = 0
        for _ in range(20000):
            x = [random.gauss(-effect, .45) for _ in range(8)]
            hit += st.mean(x) + T[7][1] * st.stdev(x) / math.sqrt(8) < 0
        print(f'typing on x64, true gain {effect} ms: shown in {100 * hit / 20000:.0f}%')


def bench():
    platform, jobs, rounds, memory = sys.argv[2], *map(int, sys.argv[3:6])
    J = [json.load(open(f)) for f in sys.argv[6:]]
    assert len(J) == jobs, 'jobs missing => no answer'
    good = []
    for runtime in ('node', 'nodeFast', 'bun', 'page'):
        for mode, key, kinds, n in (('cpu', 'ms', ['seq'], rounds), ('mem', 'heap', ['seq', 'logs', 'marks'], memory), ('mem', 'rss', ['seq', 'logs', 'marks'], memory)):
            for kind in kinds:
                D = [{(x['r'], x['arm']): x[key] for x in j if (x['runtime'], x['mode'], x['kind']) == (runtime, mode, kind)} for j in J]
                assert all(len(d) == 3 * n for d in D), f'{runtime} {mode} {kind} incomplete => no answer'
                base = st.mean(st.median(d[r, 'base'] for r in range(n)) for d in D)
                name = f'{platform} {runtime} {mode} {key} {kind} ({base:.0f})'
                diff = {a: [st.median(100 * (d[r, a] / d[r, 'base'] - 1) for r in range(n)) for d in D] for a in ('same', 'fix')}
                if key == 'rss':
                    print(f"{name:34} fix {st.mean(diff['fix']):+.2f}%  control {st.mean(diff['same']):+.2f}%  reported only")
                else:
                    good.append(row(name, '%', diff['fix'], diff['same'], LIMIT['time' if mode == 'cpu' else 'memory']))
    print(f'=> {platform}:', 'not slower and no more memory' if all(good) else f'{good.count(False)} of {len(good)} rows not shown')
    sys.exit(not all(good))


KEYS = {'warm': 10, 'output50': 1, 'typingFlood': 80, 'memory': 1}


def server(shape):
    jobs, rounds = int(sys.argv[2]), int(sys.argv[3])
    rows = [json.loads(l) for f in sys.argv[4:] for l in open(f)]
    bad = [f"{r['op']} {r['v']}: {r['err']}" for r in rows if 'err' in r]
    at = {(r['job'], r.get('r'), r['op'], r.get('v')): r for r in rows}
    J = sorted({r['job'] for r in rows})
    arms = ['nBase', 'nSame', 'nFix', 'bBase', 'bSame', 'bFix']
    if len(J) != jobs:
        bad.append(f'{len(J)} jobs')
    when = {op: list(range(rounds)) for op in KEYS}
    for j in J:
        up = {(v, r): at.get((j, r, 'up', v), {}) for v in arms for r in range(rounds)}
        if len({u.get('host') for u in up.values()}) != 1:
            bad.append(f'job {j}: different terminal hosts')
        code = {v: {up[v, r].get('code') for r in range(rounds)} for v in arms}
        for k in 'nb':
            if any(len(code[k + a]) != 1 for a in ('Base', 'Same', 'Fix')) or code[k + 'Base'] != code[k + 'Same'] or code[k + 'Base'] == code[k + 'Fix']:
                bad.append(f'job {j}: wrong daemon program {code}')
        for op, n in KEYS.items():
            for r in when[op]:
                for v in arms:
                    x = at.get((j, r, op, v), {})
                    if len(x.get('a', [])) != n:
                        bad.append(f'job {j} round {r} {op} {v}: {len(x.get("a", []))} numbers')
    print('seconds per round', [round(r['ms'] / 1000) for r in rows if r['op'] == 'roundDone'])
    print('\n'.join(bad[:15]) or 'COMPLETE AND VALID')
    if shape or bad:
        print('' if shape else '=> no answer')
        sys.exit(bool(bad))

    def diff(op, x, y, f=lambda q: st.median(q['a']), relative=False):
        return [st.median(100 * (p / q - 1) if relative else p - q for p, q in ((f(at[j, r, op, x]), f(at[j, r, op, y])) for r in when[op])) for j in J]

    good, both = [], []
    for k, name in (('n', 'Node'), ('b', 'Bun')):
        b, s, f = (k + a for a in ('Base', 'Same', 'Fix'))
        for op, unit in (('typingFlood', 'ms'), ('output50', '%'), ('memory', '%')):
            level = st.mean(st.median(st.median(at[j, r, op, b]['a']) for r in when[op]) for j in J)
            d = {v: diff(op, v, b, relative=unit == '%') for v in (s, f)}
            good.append(row(f'server {name} {op} ({level:.1f})', unit, d[f], d[s], LIMIT['server memory' if op == 'memory' else op]))
            if op == 'typingFlood':
                both.append(d)
        cpu = diff('output50', f, b, lambda q: q['dcpu'], True), diff('output50', s, b, lambda q: q['dcpu'], True)
        print(f'server {name} daemon processor time for 50 MB: fix {st.mean(cpu[0]):+.2f}%  control {st.mean(cpu[1]):+.2f}%  reported only')
    print('=> server:', 'not slower and no more memory' if all(good) else f'{good.count(False)} of {len(good)} rows not shown')
    for name, a in (('fix', 'Fix'), ('control', 'Same')):
        x = [(p + q) / 2 for p, q in zip(both[0]['n' + a], both[1]['b' + a])]
        h = T[jobs - 1][1] * st.stdev(x) / math.sqrt(jobs)
        print(f'typing beside a flood, Node and Bun together, {name}: {st.mean(x):+.2f} ms [{st.mean(x) - h:+.2f}, {st.mean(x) + h:+.2f}]')
    sys.exit(not all(good))


{'--simulate': simulate, '--bench': bench, '--server': lambda: server(False), '--server-shape': lambda: server(True)}[sys.argv[1]]()
