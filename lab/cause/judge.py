# LAB ONLY. Applies RULE.md to one processor.  python3 -I judge.py <result.jsonl>... | --shape <file> <rounds> | --self-test
import json, math, random, statistics as st, sys

ALL = ['A', 'B', 'C', 'D', 'nodeOld', 'bunA', 'bunD']
HOSTS, FIVE = ALL[:4], ALL[:5]
OPS = {'warm': ALL, 'output50': ALL, 'typingQuiet': ALL, 'typingFlood': ALL, 'ctrlC': ALL, 'raw1': HOSTS, 'raw200': HOSTS}
KEYS = {'typingFlood': 80, 'ctrlC': 10, 'raw1': 100, 'raw200': 190, 'many': 120, 'typingQuiet': 20, 'output50': 1, 'warm': 10}
JOBS, ROUNDS, T = 4, 10, 3.182


def read(files):
    return [json.loads(l) for f in files for l in open(f)]


def index(rows):
    d = {}
    for r in rows:
        if 'v' in r and r['v'] != 'all':
            d.setdefault((r['job'], r['r']), {}).setdefault(r['op'], {})[r['v']] = r
    return d


def problems(rows, rounds, jobs):
    d, bad = index(rows), []
    if len({j for j, _ in d}) != jobs or len(d) != jobs * rounds:
        bad.append(f'{len({j for j, _ in d})} jobs, {len(d)} rounds; expected {jobs} and {jobs * rounds}')
    bad += [f"round {r.get('r')} {r['op']} {r['v']}: {r['err']}" for r in rows if 'err' in r]
    for (j, r), ops in d.items():
        want = dict(OPS, **({'many': FIVE} if r % 3 == 0 else {}))
        for op, arms in want.items():
            for v in arms:
                got = ops.get(op, {}).get(v, {})
                if 'err' not in got and len(got.get('a', [])) != KEYS[op]:
                    bad.append(f"job {j} round {r} {op} {v}: {len(got.get('a', []))} numbers, expected {KEYS[op]}")
                if op == 'many' and got and got.get('count') != 200:
                    bad.append(f"job {j} round {r} many {v}: {got.get('count')} terminals")
        up = {v: x.get('host') for v, x in ops.get('up', {}).items()}
        if len(up) != 7 or len({up[v] for v in HOSTS}) != 4 or up['bunA'] != up['A'] or up['bunD'] != up['D']:
            bad.append(f'job {j} round {r}: hosts {up}')
    return bad


def p95(v):
    v = sorted(v)
    return v[math.floor(.95 * (len(v) - 1))]


def per_job(d, op, kind, x, y):
    out = []
    for j in sorted({j for j, _ in d}):
        R = [o[op] for (k, _), o in d.items() if k == j and op in o]
        if kind == 'p50':
            out.append(st.median(st.median(r[x]['a']) - st.median(r[y]['a']) for r in R))
        elif kind == 'p95':
            out.append(p95([a for r in R for a in r[x]['a']]) - p95([a for r in R for a in r[y]['a']]))
        else:
            out.append(100 * (st.median(r[x][kind] / r[x]['ms'] if op in ('raw200', 'raw1', 'many', 'typingFlood') else r[x][kind] for r in R)
                       / st.median(r[y][kind] / r[y]['ms'] if op in ('raw200', 'raw1', 'many', 'typingFlood') else r[y][kind] for r in R) - 1))
    return out


def interval(a):
    m, h = st.mean(a), T * st.stdev(a) / math.sqrt(len(a))
    return m, m - h, m + h


def show(t):
    return f'{t[0]:+.2f} [{t[1]:+.2f}, {t[2]:+.2f}]'


def level(d, op, kind, v):
    f = (lambda R: st.median(st.median(r[v]['a']) for r in R)) if kind == 'p50' else (lambda R: p95([a for r in R for a in r[v]['a']]))
    return st.mean(f([o[op] for (k, _), o in d.items() if k == j and op in o]) for j in {j for j, _ in d})


def judge(rows, x64, say=print):
    bad = problems(rows, ROUNDS, JOBS)
    if bad:
        say(f'NO ANSWER: {len(bad)} problems')
        for b in bad[:15]:
            say('  ' + b)
        return ['no answer']
    d = index(rows)
    I = lambda op, kind, x, y: interval(per_job(d, op, kind, x, y))
    for op, arms in dict(OPS, many=FIVE).items():
        for kind in ('p50', 'p95'):
            if op in ('output50', 'warm') and kind == 'p95':
                continue
            say(f'{op:12}{kind:4} ' + '  '.join(f'{v} {level(d, op, kind, v):.2f}' for v in arms))
            pairs = [('A', 'nodeOld'), ('D', 'nodeOld')] if 'nodeOld' in arms else []
            pairs += [('A', 'D'), ('A', 'B'), ('C', 'D'), ('A', 'C'), ('B', 'D')] + ([('bunA', 'bunD')] if 'bunA' in arms else [])
            say('    ' + '   '.join(f'{x}-{y} {show(I(op, kind, x, y))}' for x, y in pairs))
        for kind in ('hcpu',) + (('dcpu', 'cpu') if 'nodeOld' in arms else ()):
            if op not in ('warm', 'typingQuiet', 'raw1'):
                say(f'    {kind} %  ' + '   '.join(f'{x}/{y} {show(I(op, kind, x, y))}' for x, y in [('A', 'D'), ('B', 'D'), ('C', 'D')]))
    out = []
    T_, e = I('typingFlood', 'p50', 'A', 'nodeOld'), I('typingFlood', 'p50', 'A', 'D')
    there = T_[1] > 0 and T_[0] >= 2
    if not there:
        out.append('x64 is not affected in this setup' if x64 else 'no answer: the slowdown is not there')
    elif e[1] > 0 and e[0] >= T_[0] / 2:
        Tc, c = I('ctrlC', 'p50', 'A', 'nodeOld'), I('ctrlC', 'p50', 'A', 'D')
        out.append('the terminal host causes it' + ('' if c[1] > 0 and c[0] >= Tc[0] / 2 else ', for typing only'))
        part = lambda k, l: (lambda a, b: a[1] > 0 and b[1] > 0 and a[0] >= e[0] / 2)(I('typingFlood', 'p50', 'A', k), I('typingFlood', 'p50', l, 'D'))
        gather, lock = part('B', 'C'), part('C', 'B')
        out.append('gathering' if gather and not lock else 'writer lock' if lock and not gather else 'only both together')
    elif e[2] < T_[0] / 2:
        out.append('neither change; look at the other commits')
    else:
        out.append('undecided')
    for op in ('raw200', 'many'):
        g = I(op, 'p95', 'D', 'A')
        if g[1] <= 0:
            out.append(f'{op}: no gain shown')
            continue
        keeps = [n for n, v in (('lock alone (B)', 'B'), ('gathering alone (C)', 'C')) if I(op, 'p95', v, 'A')[0] <= g[0] / 10]
        out.append(f"{op}: gain {show(g)} ms, kept by {' and '.join(keeps) or 'neither alone'}")
    for o in out:
        say('=> ' + o)
    return out


def made_up(add):
    random.seed(4)
    rows = []
    for j in range(JOBS):
        for r in range(ROUNDS):
            want = dict(OPS, **({'many': FIVE} if r % 3 == 0 else {}))
            for i, v in enumerate(ALL):
                rows.append({'job': str(j), 'r': r, 'op': 'up', 'v': v, 'host': {'bunA': 'A', 'bunD': 'D'}.get(v, v)})
            for op, arms in want.items():
                for v in arms:
                    b = 60 if op in ('raw200', 'many') else 22
                    rows.append({'job': str(j), 'r': r, 'op': op, 'v': v, 'ms': 100, 'cpu': 50, 'dcpu': 50, 'hcpu': 50, 'count': 200,
                                 'a': [random.gauss(b + add.get((op, v), 0), 3) for _ in range(KEYS[op])]})
    return rows


def self_test():
    flood = lambda **k: {(o, v): x for o in ('typingFlood', 'ctrlC') for v, x in k.items()}
    gain = {(o, v): -40 for o in ('raw200', 'many') for v in ('A', 'B')}
    quiet = lambda s: None
    cases = [
        ('gathering', {**flood(A=4, C=4, bunA=4), **gain}, False, ['the terminal host causes it', 'gathering']),
        ('writer lock', {**flood(A=4, B=4, bunA=4), **gain}, False, ['the terminal host causes it', 'writer lock']),
        ('only together', flood(A=4), False, ['the terminal host causes it', 'only both together']),
        ('neither', flood(A=4, B=4, C=4, D=4), False, ['neither change; look at the other commits']),
        ('no slowdown', {}, False, ['no answer: the slowdown is not there']),
        ('no slowdown on x64', {}, True, ['x64 is not affected in this setup']),
    ]
    for name, add, x64, want in cases:
        got = judge(made_up(add), x64, quiet)
        assert got[:len(want)] == want, (name, got)
        if add.get(('raw200', 'A')):
            assert got[-2].endswith('kept by lock alone (B)') and got[-1].endswith('kept by lock alone (B)'), got
        else:
            assert got[-1] == 'many: no gain shown', got
        print('ok ', name, got)
    rows = made_up({})
    assert judge([r for r in rows if r['job'] != '2'], False, quiet) == ['no answer']
    broken = [dict(r, host='A') if r['op'] == 'up' and r['v'] == 'B' else r for r in rows]
    assert judge(broken, False, quiet) == ['no answer']
    print('SELF-TEST PASSES')


if __name__ == '__main__':
    if sys.argv[1] == '--self-test':
        self_test()
    elif sys.argv[1] == '--shape':
        rows = read(sys.argv[2:3])
        bad = problems(rows, int(sys.argv[3]), 1)
        print('seconds per round', [round(r['ms'] / 1000) for r in rows if r['op'] == 'roundDone'])
        # Only whether the harness loads what it claims to; never a time.
        for op, v in sorted({(r['op'], r['v']) for r in rows if r['op'] in ('raw1', 'raw200')}):
            R = [r for r in rows if r['op'] == op and r['v'] == v]
            print(op, v, 'output flowing:', all(r['mbps'] > 1 for r in R), 'host busy:', all(r['hcpu'] > 0 for r in R))
        print('host processor time seen under flood:', all(r['hcpu'] > 0 for r in rows if r['op'] in ('typingFlood', 'many') and 'hcpu' in r))
        print('\n'.join(bad[:20]) or 'SHAPE OK')
        sys.exit(bool(bad))
    else:
        files = sys.argv[1:]
        judge(read(files), any('x64' in f for f in files))
