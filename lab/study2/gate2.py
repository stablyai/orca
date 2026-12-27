# LAB ONLY. Applies STUDY2.md. Standard library only.
#   python3 -I gate2.py <result.jsonl>...      the verdict; anything but 48 full jobs is void
#   python3 -I gate2.py --shape <file.jsonl>   the shakedown: errors, dialog answers, balance and round time, no measurements
#   python3 -I gate2.py --self-test            made-up data with known answers
import collections, copy, json, math, random, statistics as st, sys

JOBS, ROUNDS, T = 48, 40, 2.0117  # T: 95%, 47 degrees of freedom
NODE, BUNS = ['nodeA', 'nodeB'], ['bun', 'bunkw']
ARMS = NODE + BUNS
EXPECT = ['agent-trust-workspace', 'agent-update-prompt']
OPS = {'startFirst': 1, 'startAgain': 1, 'idle': 1, 'warm': 10, 'output50': 1, 'colour': 3, 'agent': 1, 'typingQuiet': 20,
       'typingFlood': 80, 'ctrlC': 18, 'detect': 2, 'peak': 1, 'after': 1}
# name, op, field, kind, unit, instrument limit, margin, lower-end limit. '%' is a share of Node, worked out inside each job.
CONTROL = [
    ('typing in flood p50', 'typingFlood', 'a', 'p50', 'ms', .5, 5, 1), ('typing in flood p95', 'typingFlood', 'a', 'p95', 'ms', 1, 10, 1),
    ('ctrl+c p50', 'ctrlC', 'a', 'p50', 'ms', .5, 5, 1), ('ctrl+c p95', 'ctrlC', 'a', 'p95', 'ms', 1, 10, 1),
    ('50 MB output', 'output50', 'a', 'p50', '%', .5, 5, 1), ('colour output', 'colour', 'a', 'p50', '%', 1, 5, 1),
    ('agent output', 'agent', 'a', 'p50', '%', 1, 5, 1), ('prompt detection', 'detect', 'a', 'p50', 'ms', 2.5, 25, 5)]
OTHER = [('50 MB server cpu', 'output50', 'cpu', 'p50', '%', 0, 5, 1), ('agent server cpu', 'agent', 'cpu', 'p50', '%', 0, 5, 1),
         ('first start', 'startFirst', 'a', 'p50', '%', 0, 10, None), ('start again', 'startAgain', 'a', 'p50', '%', 0, 10, None)]
MEMORY = [('private, server', 'priv'), ('total, server only', 'rss'), ('total with children, files once', 'tree'), ('total with children, plain sum', 'sum')]
for op in ('idle', 'after', 'peak'):
    OTHER += [(f'{op}: {name}', op, field, 'p50', 'MB', 0, 0, None) for name, field in MEMORY]
INFO = [('quiet typing p50', 'typingQuiet', 'a', 'p50', 'ms', 0, None, None), ('quiet typing p95', 'typingQuiet', 'a', 'p95', 'ms', 0, None, None),
        ('flood typing server cpu', 'typingFlood', 'cpu', 'p50', '%', 0, None, None), ('50 MB daemon cpu', 'output50', 'dcpu', 'p50', '%', 0, None, None)]


def values(row, field):
    v = row[field]
    return v if isinstance(v, list) else [v]


def p95(a):
    a = sorted(a)
    return a[min(len(a) - 1, int(len(a) * .95))]


def interval(per_job):
    m, h = st.mean(per_job), T * st.stdev(per_job) / math.sqrt(len(per_job))
    return m, m - h, m + h


def read(files):
    return [json.loads(line) for f in files for line in open(f)]


def index(rows):
    """data[job][round][op][server] = row"""
    data = collections.defaultdict(lambda: collections.defaultdict(lambda: collections.defaultdict(dict)))
    twice = []
    for r in rows:
        if r['op'] in ('job', 'round', 'roundDone'):
            continue
        cell = data[r['job']][r['r']][r['op']]
        if r['v'] in cell:
            twice.append((r['job'], r['r'], r['op'], r['v']))
        cell[r['v']] = r
    return data, twice


def problems(rows, data, twice, jobs, rounds):
    out = [f'{len(twice)} rows appear twice, first {twice[0]}'] if twice else []
    out += [f"job {r['job']} round {r['r']} failed: {r['err']}" for r in rows if r['op'] == 'round']
    if len(data) != jobs:
        out.append(f'{len(data)} jobs, not {jobs}')
    done = collections.Counter(r['job'] for r in rows if r['op'] == 'roundDone')
    for j, g in data.items():
        if len(g) != rounds or done[j] != rounds:
            out.append(f'job {j}: {done[j]} full rounds of {rounds}')
        for n, ops in g.items():
            for op, count in OPS.items():
                for v in ARMS:
                    r = ops.get(op, {}).get(v)
                    if r is None:
                        out.append(f'job {j} round {n}: no {op} for {v}')
                    elif 'err' not in r and len(r['a']) != count:
                        out.append(f"job {j} round {n}: {op} for {v} has {len(r['a'])} values, not {count}")
    return out


def per_server(data, op, field, kind, unit):
    """One number per job for each server, relative to nothing, plus the paired differences the rule uses."""
    levels, pairs = {a: [] for a in ARMS}, {k: [] for k in ['control', *BUNS]}
    for g in data.values():
        rounds = [r[op] for r in g.values() if all('err' not in r[op][a] for a in ARMS)]
        if kind == 'p95':
            s = {a: p95([v for r in rounds for v in values(r[a], field)]) for a in ARMS}
            d = {'control': s['nodeB'] - s['nodeA'], **{b: s[b] - (s['nodeA'] + s['nodeB']) / 2 for b in BUNS}}
        else:
            m = [{a: st.median(values(r[a], field)) for a in ARMS} for r in rounds]
            s = {a: st.median(x[a] for x in m) for a in ARMS}
            d = {'control': st.median(x['nodeB'] - x['nodeA'] for x in m),
                 **{b: st.median(x[b] - (x['nodeA'] + x['nodeB']) / 2 for x in m) for b in BUNS}}
        base = (s['nodeA'] + s['nodeB']) / 2
        for a in ARMS:
            levels[a].append(s[a])
        for k in pairs:
            pairs[k].append(100 * d[k] / base if unit == '%' else d[k])
    return {a: st.mean(v) for a, v in levels.items()}, pairs


def judge(rows, jobs=JOBS, rounds=ROUNDS, say=print):
    data, twice = index(rows)
    bad = problems(rows, data, twice, jobs, rounds)
    if bad:
        say(f'VOID, not proven: {len(bad)} problems')
        for b in bad[:20]:
            say('  ' + b)
        return {'void': True, 'control': False, 'pass': {b: False for b in BUNS}, 'ship': None, 'why': bad}
    why = {k: [] for k in ['control', *BUNS]}
    failed = []
    show = lambda t: f'{t[0]:+.2f} [{t[1]:+.2f}, {t[2]:+.2f}]'
    say(f"{'row':42}{'nodeA':>9}{'nodeB':>9}{'bun':>9}{'bunkw':>9}  unit {'nodeB - nodeA':34}{'bun - Node':34}{'bunkw - Node':34}")
    errors = collections.Counter(r['v'] for r in rows if 'err' in r)
    for name, op, field, kind, unit, limit, margin, floor in CONTROL + OTHER + INFO:
        level, pairs = per_server(data, op, field, kind, unit)
        c = interval(pairs['control'])
        cells = []
        if limit:
            good = -limit <= c[1] and c[2] <= limit
            cells.append(f"{show(c)} {'ok' if good else 'FAIL'}")
            if not good:
                why['control'].append(name)
                failed.append((name, op, field, kind))
        else:
            cells.append(show(c))
        for b in BUNS:
            t = interval(pairs[b])
            if margin is None:
                cells.append(show(t))
                continue
            most = max(margin, .10 * (level['nodeA'] + level['nodeB']) / 2) if (kind, margin) == ('p95', 10) else margin
            good = t[2] + limit <= most and (floor is None or t[1] + limit <= floor)
            cells.append(f"{show(t)} {'ok' if good else 'FAIL'}")
            if not good:
                why[b].append(name)
        say(f'{name:42}' + ''.join(f'{level[a]:9.1f}' for a in ARMS) + f'  {unit:4} ' + ''.join(f'{c:34}' for c in cells))
    for a in ARMS:
        answers, wrong = dialogs(rows, a)
        say(f'dialogs {a}: {answers}, wrong or early {wrong}; failed operations {errors[a]}')
        for count, what in ((wrong, 'dialogs'), (errors[a], 'failed operations')):
            if count:
                why['control' if a in NODE else a].append(f'{what} ({a}: {count})')
    control = not why['control']
    ok = {b: control and not why[b] for b in BUNS}
    say('CONTROL ' + ('PASSES' if control else f"FAILS on {', '.join(why['control'])}. Not proven."))
    for b in BUNS:
        say(f"{b}: " + ('PASSES' if ok[b] else 'does not pass' + (f" ({', '.join(why[b])})" if why[b] else ', because the control failed')))
    ship = 'bun' if ok['bun'] else 'bunkw' if ok['bunkw'] else None
    say({'bun': 'SHIP bun as it is; #82799 is not needed', 'bunkw': 'SHIP with #82799, which is needed', None: 'Arm64 stays on Node'}[ship])
    if failed:
        diagnose(data, failed, say)
    return {'void': False, 'control': control, 'pass': ok, 'ship': ship, 'why': why}


def dialogs(rows, server):
    answers, wrong = collections.Counter(), 0
    for r in rows:
        if r['op'] == 'detect' and r['v'] == server and 'err' not in r:
            for i, (w, early) in enumerate(zip(r['why'], r['early'])):
                answers[f'{i}:{w}'] += 1
                wrong += early or w != EXPECT[i]
    return dict(answers), wrong


# The one diagnosis named beforehand. It cannot change the verdict.
FACTORS = ['place in step', 'start place', 'start time (s)', 'folder number', 'port (thousands)', 'on core 1', 'on core 2']


def factors(ops, op, v):
    s, r = ops['startAgain'][v], ops[op][v]
    on = lambda c: st.mean(x == c for x in r['core'])
    return [r['pos'], s['pos'], s['at'] / 1000, int(s['folder'][1:]), s['port'] / 1000, on(1), on(2)]


def solve(a, b):
    n = len(b)
    m = [row[:] + [y] for row, y in zip(a, b)]
    for i in range(n):
        p = max(range(i, n), key=lambda k: abs(m[k][i]))
        m[i], m[p] = m[p], m[i]
        if abs(m[i][i]) < 1e-9:
            return None
        for k in range(n):
            if k != i:
                f = m[k][i] / m[i][i]
                m[k] = [x - f * y for x, y in zip(m[k], m[i])]
    return [m[i][n] / m[i][i] for i in range(n)]


def fit(sums, drop=None):
    k = len(FACTORS) + 1
    a = [[sum(s[0][i][j] for q, s in sums.items() if q != drop) for j in range(k)] for i in range(k)]
    b = [sum(s[1][i] for q, s in sums.items() if q != drop) for i in range(k)]
    return solve(a, b)


def diagnose(data, failed, say):
    say('DIAGNOSIS ONLY: nodeB - nodeA per round, fitted on the differences below; errors from leaving out one job at a time')
    for name, op, field, kind in failed:
        if op == 'startFirst':
            continue
        sums = {}
        k = len(FACTORS) + 1
        for j, g in data.items():
            a, b = [[0.0] * k for _ in range(k)], [0.0] * k
            for ops in g.values():
                if any('err' in ops[op][v] for v in NODE):
                    continue
                one = p95 if kind == 'p95' else st.median
                y = one(values(ops[op]['nodeB'], field)) - one(values(ops[op]['nodeA'], field))
                x = [1.0] + [q - p for p, q in zip(factors(ops, op, 'nodeA'), factors(ops, op, 'nodeB'))]
                for i in range(k):
                    b[i] += x[i] * y
                    for l in range(k):
                        a[i][l] += x[i] * x[l]
            sums[j] = (a, b)
        whole = fit(sums)
        less = [fit(sums, j) for j in sums]
        if whole is None or None in less:
            say(f'  {name}: cannot be fitted')
            continue
        n = len(less)
        se = [math.sqrt((n - 1) / n * sum((l[i] - st.mean(q[i] for q in less)) ** 2 for l in less)) for i in range(k)]
        say(f'  {name} (one value per round, in ms)')
        for label, w, e in zip(['left over after all factors', *FACTORS], whole, se):
            say(f'    {label:30}{w:+.3f} +- {T * e:.3f}')


def shape(rows):
    data, twice = index(rows)
    rounds = max((len(g) for g in data.values()), default=0)
    bad = problems(rows, data, twice, 1, rounds)
    bad += [f"failed operation: {r['v']} round {r['r']} {r['op']}: {r['err']}" for r in rows if 'err' in r and r['op'] != 'round']
    steps = [op for op in OPS if op not in ('startFirst', 'idle', 'after')]
    for j, g in data.items() if not bad else []:
        for first in range(0, len(g) - 3, 4):
            for op in steps:
                line = [sorted(ARMS, key=lambda v: g[n][op][v]['pos']) for n in range(first, first + 4)]
                if any(len({row[i] for row in line}) != 4 for i in range(4)):
                    bad.append(f'rounds from {first}: {op} places are not balanced')
                if len({(row[i], row[i + 1]) for row in line for i in range(3)}) != 12:
                    bad.append(f'rounds from {first}: {op} neighbours are not balanced')
        for n, ops in g.items():
            for v in ARMS:
                if sorted(ops['startAgain'][q]['folder'] for q in ARMS) != ['s1', 's2', 's3', 's4']:
                    bad.append(f'round {n}: folders not dealt')
                if not all(ops[op][v].get(f, 0) > 0 for op in ('idle', 'after', 'peak') for _, f in MEMORY):
                    bad.append(f'round {n}: memory missing for {v}')
                if any(len(factors(ops, op, v)) != len(FACTORS) for op in steps if op != 'startAgain' and op != 'peak'):
                    bad.append(f'round {n}: factors missing for {v}')
                if not all(c in (0, 1, 2) for op in steps if op != 'startAgain' for c in ops[op][v]['core']):
                    bad.append(f'round {n}: {v} left its cores')
    for a in ARMS:
        answers, wrong = dialogs(rows, a)
        print(f'dialogs {a}: {answers}, wrong or early {wrong}')
        if wrong:
            bad.append(f'{a}: {wrong} wrong or early dialog answers')
    print('rounds', rounds, 'seconds each', [round(r['ms'] / 1000) for r in rows if r['op'] == 'roundDone'])
    print('SHAPE ' + (f'BAD, {len(bad)} problems' if bad else 'OK'))
    for b in bad[:30]:
        print('  ' + b)
    return not bad


# Made-up data: Node and Bun look about as they did in Study 1.
LEVEL = {'startFirst': (1220, 300), 'startAgain': (1210, 290), 'warm': (9, 8), 'output50': (5300, 5150), 'colour': (485, 365), 'agent': (407, 266),
         'typingQuiet': (6.5, 6.2), 'typingFlood': (20, 18), 'ctrlC': (30, 28), 'detect': (1988.5, 1988.7)}
CPU = {'output50': (4460, 4190), 'agent': (420, 270), 'typingFlood': (4080, 4010)}
MB = {'priv': (263, 41), 'rss': (327, 213), 'tree': (460, 350), 'sum': (620, 480)}


def made_up(jobs=JOBS, rounds=ROUNDS, seed=1):
    rng, rows = random.Random(seed), []
    for j in range(jobs):
        for r in range(rounds):
            folders = rng.sample(ARMS, 4)
            for op, count in OPS.items():
                names = rng.sample(ARMS, 4)
                for v in ARMS:
                    b = v in BUNS
                    row = {'job': str(j), 'r': r, 'op': op, 'v': v, 'pos': names.index(v)}
                    if op in ('idle', 'after', 'peak'):
                        row.update({f: m[b] * rng.gauss(1, .003) for f, m in MB.items()})
                        row['a'] = [row['priv']]
                    else:
                        row['a'] = [LEVEL[op][b] * (1 + rng.gauss(0, .001 if op == 'detect' else .02)) for _ in range(count)]
                        row['cpu'], row['dcpu'] = CPU.get(op, (100, 100))[b] + rng.choice([-10, 0, 10]), 100
                        row['core'] = [rng.randrange(3), rng.randrange(3)]
                    if op == 'detect':
                        row.update(why=EXPECT[:], early=[False, False])
                    if op == 'startAgain':
                        row.update(port=rng.randrange(33000, 60000), folder=f's{folders.index(v) + 1}', at=1e12 + r * 2e5 + rng.random() * 1e4)
                    rows.append(row)
            rows.append({'job': str(j), 'r': r, 'op': 'roundDone', 'v': 'all', 'ms': 216000})
    return rows


def self_test():
    # 1. The interval by hand: 1..48 has mean 24.5 and deviation 14, so half the width is 2.0117 * 14 / sqrt(48) = 4.0651.
    m, lo, hi = interval(range(1, 49))
    assert (round(m, 4), round(lo, 3), round(hi, 3)) == (24.5, 20.435, 28.565), (m, lo, hi)
    assert p95(range(1, 101)) == 96 and p95([3, 1, 2]) == 3
    base = made_up()

    def case(name, want, change=None, says=None):
        rows, lines = copy.deepcopy(base), []
        if change:
            rows = change(rows) or rows
        got = judge(rows, say=lines.append)
        text = '\n'.join(lines)
        seen = ('void' if got['void'] else 'control ok' if got['control'] else 'control fails', got['ship'])
        assert seen == want and (says is None or says in text), f'{name}: wanted {want} {says}, got {seen}\n{text}'
        print(f'ok  {name}: {seen[0]}, ships {seen[1]}')
        return got, text

    def shift(op, server, add=0, times=1, field='a', only=lambda r: True):
        def change(rows):
            for r in rows:
                if r['op'] == op and r['v'] == server and only(r):
                    r[field] = [x * times + add for x in r[field]] if isinstance(r[field], list) else r[field] * times + add
        return change

    def edit(op, server, **new):
        def change(rows):
            next(r for r in rows if r['op'] == op and r['v'] == server and r['job'] == '7' and r['r'] == 5).update(new)
        return change

    both = lambda *changes: lambda rows: [c(rows) for c in changes] and rows
    good, fail, void = 'control ok', 'control fails', 'void'
    case('nothing wrong', (good, 'bun'))
    # Must fail: two "identical" servers that are not.
    got, text = case('nodeB 1.5 ms slower at typing p95', (fail, None), shift('typingFlood', 'nodeB', 1.5), 'DIAGNOSIS ONLY')
    assert got['why']['control'] == ['typing in flood p50', 'typing in flood p95'] and not any(got['pass'].values()), got
    case('nodeB 0.2 ms slower at typing, inside the limit', (good, 'bun'), shift('typingFlood', 'nodeB', .2))
    case('nodeB 0.45% slower at 50 MB, interval crosses 0.5%', (fail, None), lambda rows: [shift('output50', 'nodeB', times=1.0045 + .004 * (-1) ** int(j), only=lambda r, j=j: r['job'] == str(j))(rows) for j in range(48)] and rows)
    got, _ = case('bun 8 ms slower at Ctrl+C', (good, 'bunkw'), shift('ctrlC', 'bun', 10), '#82799, which is needed')
    assert got['why']['bun'] == ['ctrl+c p50', 'ctrl+c p95'] and got['why']['bunkw'] == [], got
    # 0.8 ms is under the 1 ms lower-end limit, but not once the instrument's own 0.5 ms is added.
    got, _ = case('bun 0.8 ms slower at typing p50 only', (good, 'bunkw'), shift('typingFlood', 'bun', 2.8))
    assert 'typing in flood p50' in got['why']['bun'], got
    case('both bun servers 8% slower at colour', (good, None), both(shift('colour', 'bun', times=485 / 365 * 1.08), shift('colour', 'bunkw', times=485 / 365 * 1.08)))
    got, _ = case('bun larger with children only', (good, 'bunkw'), shift('idle', 'bun', 150, field='tree'))
    assert got['why']['bun'] == ['idle: total with children, files once'], got
    case('one early answer from bun', (good, 'bunkw'), edit('detect', 'bun', early=[True, False]))
    case('one wrong answer from nodeA', (fail, None), edit('detect', 'nodeA', why=['agent-interactive-prompt', EXPECT[1]]))
    case('one failed operation on bunkw', (good, 'bun'), edit('ctrlC', 'bunkw', err='timed out'))
    case('one failed operation on bun', (good, 'bunkw'), edit('ctrlC', 'bun', err='timed out'))
    case('one failed operation on nodeB', (fail, None), edit('ctrlC', 'nodeB', err='timed out'))
    case('a job one round short', (void, None), lambda rows: [r for r in rows if (r['job'], r['r']) != ('3', 39)])
    case('a job missing', (void, None), lambda rows: [r for r in rows if r['job'] != '3'])
    case('a failed round', (void, None), lambda rows: rows + [{'job': '3', 'r': 4, 'op': 'round', 'v': 'all', 'err': 'boot'}])
    case('a job counted twice', (void, None), lambda rows: rows + [r for r in rows if r['job'] == '3'])
    # The diagnosis must find a slowdown that comes only from the port.
    ports = {(r['job'], r['r'], r['v']): r['port'] for r in base if r['op'] == 'startAgain'}

    def by_port(rows):
        for r in rows:
            if r['op'] == 'typingFlood':
                r['a'] = [x + .3 * (ports[r['job'], r['r'], r['v']] / 1000 - 46) + 2 * (r['v'] == 'nodeB') for x in r['a']]

    _, text = case('typing slower with the port number', (fail, None), by_port)
    found = {l[4:34].strip(): float(l[34:].split()[0]) for l in text.split('typing in flood p50 (one')[1].split('\n')[1:9]}
    assert abs(found['port (thousands)'] - .3) < .01 and abs(found['left over after all factors'] - 2) < .05 and abs(found['place in step']) < .05, found
    print('ok  the diagnosis finds the port and the part it does not explain')
    print('SELF-TEST PASSES')


if __name__ == '__main__':
    if sys.argv[1:] == ['--self-test']:
        self_test()
    elif sys.argv[1] == '--shape':
        sys.exit(0 if shape(read(sys.argv[2:])) else 1)
    else:
        judge(read(sys.argv[1:]))
