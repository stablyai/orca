# LAB ONLY. python3 judge.py <row set> <rounds expected> <file.jsonl>...   applies RULE.md
#   --trial: `same` against `off` only.
import json, math, statistics as st, sys
from collections import defaultdict

TRIAL = '--trial' in sys.argv
name, want, *files = [a for a in sys.argv[1:] if not a.startswith('--')]
LIMIT = 10  # percentage points
T = {1: 12.706, 2: 4.303, 4: 2.776, 9: 2.262, 11: 2.201, 23: 2.069, 29: 2.045, 39: 2.023, 47: 2.012, 59: 2.001, 79: 1.990, 95: 1.985}


def t95(n):
    return T[max((k for k in T if k <= n - 1), default=min(T))]


def interval(x):
    h = t95(len(x)) * st.stdev(x) / math.sqrt(len(x))
    return st.mean(x) - h, st.mean(x) + h


values = {}
rounds = set()
drops, short, edge, timeouts, jobs = defaultdict(set), [], defaultdict(list), [], []
for f in files:
    rows = [json.loads(l) for l in open(f)]
    done = {x['r'] for x in rows if x['op'] == 'done' and x['r'] >= 0}
    rounds |= {(f, r) for r in done}
    jobs.append((f, len(done), len({x['r'] for x in rows if 'r' in x and x['r'] >= 0} - done)))
    # A round where a build dropped text in a flood gives that build no flood time.
    lost = {(x['r'], x['arm']) for x in rows if x['op'] == 'output' and x['dropped']}
    for x in rows:
        if x['op'] == 'timeout':
            timeouts.append((f, x))
        if x['op'] in ('first', 'output', 'delay', 'fill'):
            # The warm-up counts here: a drop is a drop.
            drops[x['arm']] |= {(f, x['r'])} if x['dropped'] else set()
            if 'mb' in x and not x['dropped']:
                short.append((x['mb'], x['bytes'], f, x['r'], x['arm']))
        if x.get('r', -1) not in done:
            continue
        if x['op'] == 'edge':
            edge[f, x['r'], x['arm']].append(x['dropped'])
        key = lambda metric: values.setdefault((metric, x['arm']), {}).setdefault((f, x['r']), [])
        if x['op'] in ('idle0', 'idle1'):
            key(x['op']).append(x['now'])
            if x['op'] == 'idle1':
                key('peak').append(x['peak'])
        elif x['op'] == 'output' and (x['r'], x['arm']) not in lost:
            key('output').append(x['ms'])
            key('cpu').append(x['cpu'])
        elif x['op'] == 'delay':
            a = sorted(x['all'])
            key('delay50').append(st.median(a))
            key('delay95').append(a[math.ceil(.95 * len(a)) - 1])
print(f'{name}: {len(rounds)} of {want} rounds' + ('' if len(rounds) == int(want) else '  INCOMPLETE'))
for metric in ('idle0', 'idle1', 'peak', 'output', 'cpu', 'delay50', 'delay95'):
    unit = 'MB' if metric in ('idle0', 'idle1', 'peak') else 'ms'
    V = {arm: {i: st.mean(v) for i, v in values[metric, arm].items()} for arm in ('off', 'same', 'on') if (metric, arm) in values}
    level = st.mean(V['off'].values())
    out, low_high = f'{metric:8} off {level:8.2f} {unit}', {}
    for arm in V:
        if arm == 'off':
            continue
        both = [i for i in V['off'] if i in V[arm]]
        d = [100 * math.log(V[arm][i] / V['off'][i]) for i in both]
        a = [V[arm][i] - V['off'][i] for i in both]
        if len(both) < .75 * len(rounds):
            out += f' | {arm} only {len(both)} rounds with a time'
            low_high[arm] = (-math.inf, math.inf)
            continue
        low, high = low_high[arm] = interval(d)
        la, ha = interval(a)
        out += f' | {arm} {st.mean(d):+6.2f}% [{low:+.2f}, {high:+.2f}] {st.mean(a):+.2f} {unit} [{la:+.2f}, {ha:+.2f}]'
    low, high = low_high['same']
    quiet = low > -3 and high < 3
    if TRIAL or 'on' not in V:
        print(out, '' if quiet else '  too noisy')
        continue
    low, high = low_high['on']
    verdict = 'NO ANSWER (control)' if not quiet else 'passed' if high <= 3 else 'COST' if low > 0 else 'NO ANSWER'
    saving = ' saving' if unit == 'MB' and high < 0 else ''
    print(out, '=>', verdict + saving)

# Text dropped although no pause was asked for: rounds with a drop, warm-up included.
arms = [a for a in ('off', 'same', 'on') if ('idle1', a) in values]
print('drops without a pause, rounds:', {a: len(drops[a]) for a in arms}, sorted(drops['on']) if drops['on'] else '')
if 'on' in arms:
    mine, all_ = len(drops['on']), sum(len(drops[a]) for a in arms)
    p = sum(math.comb(all_, k) * (1 / 3) ** k * (2 / 3) ** (all_ - k) for k in range(mine, all_ + 1))
    print(f'  chance of so many or more in `on` if all are equal: {p:.3f} =>', 'LOSS' if all_ and p < .025 else 'no difference shown')
# At the edge: share of floods with a drop, per round, in percentage points.
low_high = {}
line = 'edge drops'
for a in arms:
    share = {i[:2]: 100 * st.mean(v) for i, v in edge.items() if i[2] == a}
    if a == 'off':
        base = share
        line += f' off {st.mean(share.values()):.1f}% of {sum(len(v) for i, v in edge.items() if i[2] == a)}'
        continue
    d = [share[i] - base[i] for i in base]
    low, high = low_high[a] = interval(d)
    line += f' | {a} {st.mean(d):+.1f} points [{low:+.1f}, {high:+.1f}]'
low, high = low_high['same']
quiet = low > -LIMIT and high < LIMIT and 30 <= st.mean(base.values()) <= 70
if 'on' in arms:
    low, high = low_high['on']
    line += ' => ' + ('NO ANSWER (control)' if not quiet else 'LOSS' if low > 0 else 'passed' if high <= LIMIT else 'NO ANSWER')
print(line, '' if quiet else '  too noisy')
# A drop without an image would be lost text. ConPTY redraws, so on Windows the byte counts are only shown.
for mb in sorted({m for m, *_ in short}):
    b = [x for x in short if x[0] == mb]
    top = max(x[1] for x in b)
    print(f'{mb} MB without a drop: {min(x[1] for x in b)} to {top} bytes;', 'missing over 0.2%:', [x[2:] for x in b if x[1] < .998 * top][:5])
print('waits that ran out:', [(f, x['arm'], x['mark'], x.get('screenHasMark')) for f, x in timeouts] or 'none')
print('jobs (finished rounds, broken rounds):', [(n, bad) for _, n, bad in jobs])
