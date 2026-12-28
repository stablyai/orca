# LAB ONLY. Applies lab/tun/RULE.md.   python3 -I judge.py [--shape] <jobs> <rounds> <result.jsonl>...
import json, math, statistics as st, sys

shape = sys.argv[1] == '--shape'
jobs, rounds, files = int(sys.argv[1 + shape]), int(sys.argv[2 + shape]), sys.argv[3 + shape:]
T = {1: 6.314, 5: 2.015, 7: 1.895}.get(jobs - 1, 2.0)
T2 = {1: 12.706, 5: 2.571, 7: 2.365}.get(jobs - 1, 2.3)
J, bad = [], [] if len(files) == jobs else [f'{len(files)} jobs']
for f in files:
    rows = [json.loads(l) for l in open(f)]
    bad += [x['err'] for x in rows if 'err' in x]
    d = {(x['op'], x['r'], x.get('v')): x for x in rows if 'r' in x}
    bad += [f'{f[-20:]} {op} {r} {v}' for op, n in (('up', 0), ('idle', 0), ('output50', 1), ('typingFlood', 80), ('memory', 0)) for r in range(rounds) for v in ('n-plain', 'n-same', 'n-tun', 'b-plain', 'b-same', 'b-tun') if (op, r, v) not in d or n and len(d[op, r, v].get('a', [])) != n]
    J.append(d)
print('\n'.join(bad[:15]) or 'COMPLETE')
if bad or shape:
    sys.exit(bool(bad))
priv = lambda x, who: x[who]['Private_Dirty'] + x[who]['Private_Clean'] if who != 'both' else priv(x, 'server') + priv(x, 'daemon')
dirty = lambda who: lambda x: x[who]['Private_Dirty']
ROWS = [('typing beside a flood, ms', 'typingFlood', lambda x: st.median(x['a']), 1, False), ('50 MB output, ms', 'output50', lambda x: x['a'][0], 2, True), ('processor time for 50 MB, server, ms', 'output50', lambda x: x['cpu'], None, True), ('processor time for 50 MB, daemon, ms', 'output50', lambda x: x['dcpu'], None, True), ('start, ms', 'up', lambda x: x['start'], None, False), ('processor time to start, ms', 'up', lambda x: x['startCpu'], None, False)]
for op in ('idle', 'memory'):
    ROWS += [(f'{op}: {who} private dirty, MB', op, dirty(who), None, False) for who in ('server', 'daemon')] + [(f'{op}: daemon and server Pss, MB', op, lambda x: x['daemon']['Pss'] + x['server']['Pss'], None, False)]
for kind, R in (('first start', range(0, rounds, 2)), ('later start', range(1, rounds, 2)), ('all', range(rounds))):
    print(f'== {kind}; compile cache KB before start', {v: st.median(d['up', r, v]['cached'] for d in J for r in R) for v in ('n-plain', 'n-tun')})
    for k in 'nb':
        for name, op, f, limit, relative in ROWS:
            if (kind == 'all') != (limit is not None):
                continue
            out = {}
            for v in ('same', 'tun'):
                x = [st.median((100 * (f(d[op, r, f'{k}-{v}']) / f(d[op, r, f'{k}-plain']) - 1) if relative else f(d[op, r, f'{k}-{v}']) - f(d[op, r, f'{k}-plain'])) for r in R) for d in J]
                out[v] = (st.mean(x), T * st.stdev(x) / math.sqrt(jobs), T2 * st.stdev(x) / math.sqrt(jobs))
            level = {v: st.mean(st.median(f(d[op, r, f'{k}-{v}']) for r in R) for d in J) for v in ('plain', 'tun')}
            m, h, h2 = out['tun']
            u = '%' if relative else ''
            note = '' if limit is None else f'  limit +{limit}{u}: ' + ('no answer' if abs(out['same'][0]) + out['same'][1] >= limit else 'not slower' if m + h < limit else 'NOT SHOWN')
            print(f"  {'Node' if k == 'n' else 'Bun '} {name:42} {level['plain']:8.1f} -> {level['tun']:8.1f}   {m:+.2f}{u} [{m - h2:+.2f}, {m + h2:+.2f}]  control {out['same'][0]:+.2f}{u}{note}")
