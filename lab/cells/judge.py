# LAB ONLY. Applies lab/cells/RULE.md.
#   judge.py bench <platform> <jobs> <result.json>...   | server <arch> <jobs> <rounds> <file.jsonl>...   | window <jobs> <dir>...
#   parts <platform> <jobs> <result.json>...   main plus one part of the PR each; reported, never judged
#   --second: second stage, interval of 99% for WORSE. --todo <file>: writes the rows that need the second stage.
#   --want <file>: first stage's --todo list; every row of its programs that ran must be there (completeness only, no verdict).
#   With --control only identical builds are compared and printed; --shape prints only whether everything is there.
import json, math, os, re, statistics as st, sys

CONTROL, SHAPE = '--control' in sys.argv, '--shape' in sys.argv
SECOND = '--second' in sys.argv
TO = sys.argv[sys.argv.index('--todo') + 1] if '--todo' in sys.argv else None
WANT = sys.argv[sys.argv.index('--want') + 1] if '--want' in sys.argv else None
A = [a for a in sys.argv[1:] if not a.startswith('--') and a not in (TO, WANT)]
T1 = {1: 6.314, 2: 2.92, 3: 2.353, 4: 2.132, 5: 2.015, 6: 1.943, 7: 1.895, 15: 1.753}
T2 = {1: 12.706, 2: 4.303, 3: 3.182, 4: 2.776, 5: 2.571, 6: 2.447, 7: 2.365, 15: 2.131}
T3 = {3: 5.841, 5: 4.032, 7: 3.499, 15: 2.947}
RISE = .7
TODO = []
PARTS = ('lines', 'options', 'lazy', 'parser')


def trimmed(x):
    x = sorted(x)
    k = len(x) // 5
    return st.mean(x[k:len(x) - k])


def half(x, t):
    return t[len(x) - 1] * st.stdev(x) / math.sqrt(len(x))


def verdict(fix, same, limit, rise):
    c, h = st.mean(same), half(same, T1)
    if c + h >= limit or c - h <= -limit:
        return 'NO ANSWER, control too noisy'
    m = st.mean(fix)
    if m >= rise and m - half(fix, T3 if SECOND else T2) > 0:
        return 'WORSE'
    if m + half(fix, T1) >= limit:
        return 'NOT SHOWN'
    return 'better' if m + half(fix, T2) < 0 and m <= -rise else 'passed'


def row(name, D, limit, rise=RISE, unit='%'):
    """D: arm -> one difference from base per job."""
    show = lambda x: f'{st.mean(x):+6.2f}{unit} [{st.mean(x) - half(x, T2):+.2f}, {st.mean(x) + half(x, T2):+.2f}]'
    if CONTROL:
        print(f"{name:44} control {show(D['same'])} per job {[round(q, 2) for q in D['same']]}")
        return 'passed'
    if 'fix' not in D:
        print(f"{name:44} control {show(D['same'])}")
        for p in PARTS:
            print(f"{'':12}part {p:8} {show(D[p])}", 'costs' if st.mean(D[p]) - half(D[p], T2) > 0 and st.mean(D[p]) >= rise else 'gains' if st.mean(D[p]) + half(D[p], T2) < 0 and st.mean(D[p]) <= -rise else '')
        return 'passed'
    v = verdict(D['fix'], D['same'], limit, rise)
    print(f"{name:44} PR {show(D['fix'])} limit +{limit}  control {st.mean(D['same']):+.2f}  {v}")
    for p in PARTS:
        if p in D:
            w = verdict(D[p], D['same'], limit, rise)
            if w in ('WORSE', 'better'):
                print(f"{'':12}part {p:8} {show(D[p])} {w}")
    return v


def end(what, bad, seen):
    if TO:
        json.dump(TODO, open(TO, 'w'), indent=1)
    print({v: seen.count(v) for v in sorted(set(seen))})
    print(f'=> {what}:', 'no answer' if bad else 'passed' if all(v in ('passed', 'better') for v in seen) else 'NOT PASSED')


def complete(bad):
    print('\n'.join(bad[:15]) or 'COMPLETE')
    if SHAPE or bad:
        sys.exit(bool(bad))


def bench():
    platform, jobs, files = A[1], int(A[2]), A[3:]
    only_parts = A[0] == 'parts'
    J = [json.load(open(f)) for f in files]
    bad = [] if len(J) == jobs else [f'{len(J)} jobs']
    cpu = [{(x['runtime'], x['r'], x['arm']): x['passes'] for x in j if x['mode'] == 'cpu'} for j in J]
    mem = [{(x['runtime'], x['kind'], x['arm']): [] for x in j if x['mode'] == 'mem'} for j in J]
    for j, m in zip(J, mem):
        for x in j:
            if x['mode'] == 'mem':
                m[x['runtime'], x['kind'], x['arm']].append(x)
    arms = sorted({k[2] for c in cpu for k in c})
    want = ['base', 'same'] + ([] if CONTROL else [*PARTS] if only_parts else ['fix'])
    shape = {(t, r) for t, r, _ in cpu[0]}
    for n, (c, m) in enumerate(zip(cpu, mem)):
        bad += [f'job {n} {t} {r} {a}' for t, r in shape for a in want if len(c.get((t, r, a), [])) != 12]
        bad += [f'job {n} memory {t} {k} {a}' for t, k, _ in mem[0] for a in want if (t, k, a) not in m]
    if SECOND and not WANT:
        bad.append('second stage without --want')
    rows = {(t, op) for t, op, _ in json.load(open(WANT)) if any(t == q for q, _ in shape)} if WANT else None
    for n, c in enumerate(cpu):
        bad += [f'job {n} {t} {r} {a}: wrong rows' for (t, r, a), ps in c.items() if any(not p or rows and set(p) != {op for q, op in rows if q == t} for p in ps)]
    complete(bad)
    seen, clock = [], 1 if 'windows' in platform else 0
    for t in [t for t in ('bun', 'node', 'nodeFast', 'page') if any(q == t for q, _ in shape)]:
        R = sorted(r for q, r in shape if q == t)
        for op in cpu[0][t, R[0], 'base'][0]:
            level = st.median(p[op][clock] for c in cpu for r in R for p in c[t, r, 'base'])
            D = {a: [trimmed([100 * trimmed([2 * (p[op][clock] - q[op][clock]) / (p[op][clock] + q[op][clock]) for p, q in zip(c[t, r, a], c[t, r, 'base'])]) for r in R]) for c in cpu] for a in arms if a != 'base'}
            v = row(f'{platform} {t} {op} ({level:.1f} ms)', D, 2)
            seen.append(v)
            if v not in ('passed', 'better'):
                TODO.append([t, op, v])
                # Some rows jump between two speeds from one start of the program to the next.
                med = {a: [st.median(p[op][clock] for p in c[t, r, a]) for c in cpu for r in R] for a in want}
                low = sorted(sum(med.values(), []))[len(R)]
                print(' ' * 12 + 'starts of the program slower than 2.5x the usual:', {a: f'{sum(x > 2.5 * low for x in m)}/{len(m)}' for a, m in med.items()})
        for k in [k for k in ('idle', 'seq', 'logs', 'marks', 'read', 'linkrow', 'accents') if (t, k, 'base') in mem[0]]:
            for field, limit in (('heap', 1), ('rss', 3)):
                level = st.mean(x[field] for m in mem for x in m[t, k, 'base'])
                D = {a: [100 * (st.median(x[field] for x in m[t, k, a]) / st.median(x[field] for x in m[t, k, 'base']) - 1) for m in mem] for a in arms if a != 'base'}
                v = row(f"{platform} {t} memory {k} {field} ({level:.0f} MB){'' if field == 'heap' else ' reported'}", D, limit)
                if field == 'heap':
                    seen.append(v)
                    if v not in ('passed', 'better'):
                        TODO.append([t, f'memory {k}', v])
    end(platform, bad, seen)


def server():
    arch, jobs, rounds, files = A[1], int(A[2]), int(A[3]), A[4:]
    J = [[json.loads(l) for l in open(f)] for f in files]
    bad = [] if len(J) == jobs else [f'{len(J)} jobs']
    slots = ['base', 'same'] + ([] if CONTROL else ['fix'])
    data = []
    KEYS = {'output50': 1, 'styled': 1, 'typingFlood': 80}
    for n, rows in enumerate(J):
        bad += [f"job {n}: {x['err']}" for x in rows if 'err' in x]
        at = {(x['r'], x['op'], x['v']): x for x in rows if 'r' in x}
        for r in range(rounds):
            for k in 'nb':
                for s in slots:
                    bad += [f'job {n} round {r} {op} {k}-{s}' for op, c in KEYS.items() if len(at.get((r, op, f'{k}-{s}'), {}).get('a', [])) != c]
                    bad += [f'job {n} round {r} {op} {k}-{s}' for op in ('idleMemory', 'fullMemory', 'up') if (r, op, f'{k}-{s}') not in at]
        up = [x for x in rows if x['op'] == 'up']
        code = {v: {x['code'] for x in up if x['v'] == v} for v in {x['v'] for x in up}}
        if len({x['host'] for x in up}) != 1 or any(len(c) != 1 for c in code.values()) or any(code[k + '-base'] != code[k + '-same'] or not CONTROL and code[k + '-base'] == code[k + '-fix'] for k in 'nb'):
            bad.append(f'job {n}: wrong programs')
        data.append(at)
    complete(bad)
    seen = []
    for k, name in (('n', 'Node'), ('b', 'Bun')):
        def D(op, f, relative=True):
            return {s: [st.median((100 * (f(d[r, op, f'{k}-{s}']) / f(d[r, op, f'{k}-base']) - 1)) if relative else f(d[r, op, f'{k}-{s}']) - f(d[r, op, f'{k}-base']) for r in range(rounds)) for d in data] for s in slots[1:]}

        def level(op, f):
            return st.mean(st.median(f(d[r, op, f'{k}-base']) for r in range(rounds)) for d in data)
        for op in ('output50', 'styled'):
            f = lambda x: x['a'][0]
            seen.append(row(f'{arch} {name} {op} ({level(op, f):.0f} ms)', D(op, f), 2))
            g = lambda x: x['dcpu']
            row(f'   reported: daemon processor time ({level(op, g):.0f} ms)', D(op, g), 2)
        f = lambda x: st.median(x['a'])
        seen.append(row(f'{arch} {name} typing beside a flood ({level("typingFlood", f):.1f} ms)', D('typingFlood', f, False), 1, .3, 'ms'))
        for op in ('idleMemory', 'fullMemory'):
            for part, f in (('total', lambda x: x['daemon']['Pss'] + x['server']['Pss']), ('daemon', lambda x: x['daemon']['Private_Dirty']), ('server', lambda x: x['server']['Private_Dirty'])):
                seen.append(row(f'{arch} {name} {op} {part} ({level(op, f):.0f} MB)', D(op, f), 3))
    end('server ' + arch, bad, seen)


def window():
    jobs, dirs = int(A[1]), A[2:]
    J = []
    for d in dirs:
        S = {}
        for name in sorted(os.listdir(d)):
            m = re.match(r'\d+-(base|same|fix)(-gpu)?(-normal)?$', name)
            f = os.path.join(d, name, 'results.json')
            if m and os.path.exists(f):
                x = json.load(open(f))
                S[m[1], bool(m[2]), bool(m[3])] = find(x)
        J.append(S)
    slots = ['base', 'same'] + ([] if CONTROL else ['fix'])
    shapes = [(True, False), (False, False), (True, True)]
    bad = [] if len(J) == jobs else [f'{len(J)} jobs']
    bad += [f'{d} {s} gpu={g} normal={n}' for d, S in zip(dirs, J) for s in slots for g, n in shapes if 'live' not in S.get((s, g, n), {})]
    complete(bad)
    seen = []
    for g, n in shapes:
        name = ('normal use' if n else 'flood') + (', GPU' if g else ', no GPU')
        use = lambda x: st.median(x[f'use{i}']['renderer'] for i in (12, 14, 16, 18, 20))
        rows = [('highest while it runs', lambda x: x['during']['peak'])] + ([('in use', use)] if n else [('10 s after', lambda x: x['work10']['renderer'])]) + [('390 s after', lambda x: x['work390']['renderer']), ('live', lambda x: x['live']['renderer'])]
        for label, f in rows:
            D = {s: [f(S[s, g, n]) - f(S['base', g, n]) for S in J] for s in slots[1:]}
            level = st.mean(f(S['base', g, n]) for S in J)
            if label == 'live':
                seen.append(row(f'{name}: {label} ({level:.0f} MB)', D, 5, 2, ' MB'))
            else:
                med = {s: st.median(x) for s, x in D.items()}
                limit = 25 if not g and label in ('highest while it runs', '10 s after') else 10
                v = 'NO ANSWER, control too noisy' if abs(med['same']) > limit else 'passed' if CONTROL or med['fix'] <= limit else 'NOT PASSED'
                print(f'{name}: {label} ({level:.0f} MB): median difference {med} limit +{limit} MB, each {({s: [round(q) for q in x] for s, x in D.items()})} {v}')
                seen.append(v)
        for label, f in (('terminal process, 390 s after', lambda x: x['work390']['host']), ('terminal process, live', lambda x: x['live']['host'])):
            D = {s: [f(S[s, g, n]) - f(S['base', g, n]) for S in J] for s in slots[1:]}
            seen.append(row(f"{name}: {label} ({st.mean(f(S['base', g, n]) for S in J):.0f} MB)", D, 5, 2, ' MB'))
        if not n:
            f = lambda x: st.median(x['out'])
            D = {s: [100 * (f(S[s, g, n]) / f(S['base', g, n]) - 1) for S in J] for s in slots[1:]}
            seen.append(row(f"{name}: time of 1,000,000 lines ({st.mean(f(S['base', g, n]) for S in J):.0f} ms)", D, 5, 2))
        for label, f in (('reported: window processor time', lambda x: x['during']['window']), ('reported: rest of the app', lambda x: x['during']['app'])):
            D = {s: [100 * (f(S[s, g, n]) / f(S['base', g, n]) - 1) for S in J] for s in slots[1:]}
            row(f"{name}: {label} ({st.mean(f(S['base', g, n]) for S in J) / 1000:.1f} s)", D, 5, 2)
    end('window', bad, seen)


def find(x):
    """The step's numbers, wherever the driver put them."""
    if isinstance(x, dict):
        if 'live' in x and 'during' in x:
            return x
        x = list(x.values())
    if isinstance(x, list):
        for y in x:
            z = find(y)
            if z:
                return z
    return {}


{'bench': bench, 'parts': bench, 'server': server, 'window': window}[A[0]]()
