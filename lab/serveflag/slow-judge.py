# LAB ONLY. python3 slow-judge.py <name> <rounds expected> <file.jsonl>...   applies "Changes of 2026-12-31" in next/RULE.md
import json, math, statistics as st, sys
from collections import defaultdict
name, want, *files = sys.argv[1:]
T = {5: 2.571, 11: 2.201, 23: 2.069, 47: 2.012}


def interval(x):
    if len(x) < 6:
        return -math.inf, math.inf
    h = T[max(k for k in T if k <= len(x) - 1)] * st.stdev(x) / math.sqrt(len(x))
    return st.mean(x) - h, st.mean(x) + h


def p95(a):
    return sorted(a)[math.ceil(.95 * len(a)) - 1]


def verdict(on, same, limit, control, zero=0):
    if not (same[0] > -control and same[1] < control):
        return 'NO ANSWER (control)'
    return 'passed' if on[1] <= limit else 'COST' if on[0] > zero else 'NO ANSWER'


assert verdict((-5, 50), (-9, 9), 100, 100) == 'passed'
assert verdict((5, 150), (-9, 9), 100, 100) == 'COST'
assert verdict((-5, 150), (-9, 9), 100, 100) == 'NO ANSWER'
assert verdict((-5, 50), (-9, 150), 100, 100) == 'NO ANSWER (control)'
V = defaultdict(dict)
extra = defaultdict(list)
rounds = set()
for f in files:
    rows = [json.loads(l) for l in open(f)]
    done = {x['r'] for x in rows if x['op'] == 'done' and x['r'] >= 0}
    rounds |= {(f, r) for r in done}
    for x in rows:
        if x.get('r', -1) not in done:
            continue
        i = f, x['r']
        if x['op'] == 'cell':
            c = f"{x['rate']} MB/s {x['rtt']:4} ms {x['load']:6}"
            ages = [a for a in x['ages'] if a is not None]
            extra[c, x['arm']].append((x['drops'], x['unanswered'], len(ages)))
            if len(ages) < 100 or len(x['keys']) < 30:
                continue
            for k, v in (('age50', st.median(ages)), ('age95', p95(ages)), ('key50', st.median(x['keys'])), ('key95', p95(x['keys'])), ('ctrl+c', x['ctrlc'])):
                V[c, k, x['arm']][i] = v
        elif x['op'] == 'viewers':
            V['viewers', 'peak', x['arm']][i] = x['settled']['peak']
            V['viewers', 'settled', x['arm']][i] = x['settled']['now']
            V['viewers', 'before', x['arm']][i] = x['before']['now']
            extra['viewers', x['arm']].append((x['dropped'], round(x['ms']), x['closed']))
print(f'{name}: {len(rounds)} of {want} rounds' + ('' if len(rounds) == int(want) else '  INCOMPLETE'))
for c, k in dict.fromkeys(key[:2] for key in V):
    off = V[c, k, 'off']
    level = st.mean(off.values())
    line, got = f'{c} {k:7} off {level:7.0f}', {}
    for arm in ('same', 'on'):
        d = [v - off[i] for i, v in V[c, k, arm].items() if i in off]
        got[arm] = interval(d) if len(d) >= .75 * len(rounds) else (-math.inf, math.inf)
        if d:
            line += f' | {arm} {st.mean(d):+7.0f} [{got[arm][0]:+.0f}, {got[arm][1]:+.0f}] n={len(d)}'
    if k == 'before':
        print(line, '(information)')
    elif c == 'viewers':
        print(line, 'MB =>', verdict(got['on'], got['same'], 0, .03 * level))
    else:
        limit = max(100, .1 * level)
        print(line, f'ms, limit {limit:.0f} =>', verdict(got['on'], got['same'], limit, limit))
for (c, arm), v in extra.items():
    print(f'  {c} {arm:4}', 'drops, unanswered keys, samples' if c != 'viewers' else 'terminals with a drop, ms, closed', [st.mean(x) for x in zip(*v)])
