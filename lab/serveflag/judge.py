# LAB ONLY. python3 judge.py <row set> <rounds expected> <file.jsonl>...   applies RULE.md
#   --trial: `same` against `off` only.
import json, math, statistics as st, sys

TRIAL = '--trial' in sys.argv
name, want, *files = [a for a in sys.argv[1:] if not a.startswith('--')]
T = {4: 2.776, 9: 2.262, 11: 2.201, 23: 2.069, 29: 2.045, 39: 2.023, 47: 2.012, 59: 2.001, 79: 1.990, 95: 1.985}


def t95(n):
    return T[max((k for k in T if k <= n - 1), default=min(T))]


def interval(x):
    h = t95(len(x)) * st.stdev(x) / math.sqrt(len(x))
    return st.mean(x) - h, st.mean(x) + h


values = {}
rounds = set()
for f in files:
    rows = [json.loads(l) for l in open(f)]
    done = {x['r'] for x in rows if x['op'] == 'done' and x['r'] >= 0}
    rounds |= {(f, r) for r in done}
    for x in rows:
        if x.get('r', -1) not in done:
            continue
        key = lambda metric: values.setdefault((metric, x['arm']), {}).setdefault((f, x['r']), [])
        if x['op'] in ('idle0', 'idle1'):
            key(x['op']).append(x['now'])
            if x['op'] == 'idle1':
                key('peak').append(x['peak'])
        elif x['op'] == 'output':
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
        d = [100 * math.log(V[arm][i] / V['off'][i]) for i in V['off']]
        a = [V[arm][i] - V['off'][i] for i in V['off']]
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
