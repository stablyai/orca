# LAB ONLY. Applies lab/trim/RULE2.md.   python3 -I judge2.py [--shape] <family> <arch> <speed files..> -- <memory files..>
import json, math, statistics as st, sys
shape = sys.argv[1] == '--shape'
fam, arch, *files = sys.argv[1 + shape:]
cut = files.index('--')
SPEED, MEM, REST, BUSY, MIN = 40, 10, 3, 5, 15
SETS = {'speed': (files[:cut], 14), 'memory': (files[cut + 1:], MEM)}
T = {13: (1.7709, 2.1604), 9: (1.8331, 2.2622)}
V = ('rel', 'same', 'main', 'fix')
NEED = {
    'speed': [(op, r, n) for op, n in (('up', 0), ('idle', 0), ('output50', 1), ('typingFlood', 80), ('memory12', 0)) for r in range(SPEED)],
    'memory': [(op, r, 0) for op in ('up', 'idle', 'rested', 'memory300') for r in range(REST)] + [(f'busy{m}', r, 0) for r in range(REST, REST + BUSY) for m in range(1, MIN + 1)],
}
D, bad = {}, []
for k, (names, want) in SETS.items():
    if len(names) != want: bad.append(f'{k}: {len(names)} of {want} jobs')
    D[k] = []
    for f in names:
        rows = [json.loads(l) for l in open(f)]
        bad += [f'{f[-24:]} {x["err"]}' for x in rows if 'err' in x]
        d = {(x['op'] + str(x.get('after', '')), x['r'], x.get('v')): x for x in rows if 'r' in x}
        bad += [f'{f[-24:]} {op} {r} {v}' for op, r, n in NEED[k] for v in V if (op, r, v) not in d or n and len(d[op, r, v].get('a', [])) != n]
        D[k].append(d)
print('\n'.join(bad[:15]) or 'COMPLETE')
if bad or shape: sys.exit(bool(bad))
who = lambda w: lambda d, op, r, v: d[op, r, v][w]['Private_Dirty']
S = range(SPEED); first, later = [r for r in S if r % 2 == 0], [r for r in S if r % 2]
ssh = fam == 'ssh-node'
# name, set, op, rounds, value, unit, limit against main, judged against v1.4.324
ROWS = [
    ('typing beside a flood, ms', 'speed', 'typingFlood', S, lambda d, o, r, v: st.median(d[o, r, v]['a']), 'ms', .5, False),
    ('50 MB output', 'speed', 'output50', S, lambda d, o, r, v: d[o, r, v]['a'][0], '%', 1, False),
    ('first start', 'speed', 'up', first, lambda d, o, r, v: d[o, r, v]['start'], '%', 2, False),
    ('later start', 'speed', 'up', later, lambda d, o, r, v: d[o, r, v]['start'], '%', 3, False),
    ('server processor time, 50 MB', 'speed', 'output50', S, lambda d, o, r, v: d[o, r, v]['cpu'], '%', None, False),
    ('daemon processor time, 50 MB', 'speed', 'output50', S, lambda d, o, r, v: d[o, r, v]['dcpu'], '%', None, False),
]
for w in ('server', 'daemon'):
    busy = lambda d, o, r, v, w=w: st.mean(d[f'busy{m}', r, v][w]['Private_Dirty'] for m in range(4, MIN + 1))
    lim = None if ssh else 'mem'
    ROWS += [
        (f'{w} MB, first start', 'speed', 'idle', first, who(w), 'MB', lim, True),
        (f'{w} MB, later start', 'speed', 'idle', later, who(w), 'MB', lim, True),
        (f'{w} MB, 5 quiet minutes', 'memory', 'rested', range(REST), who(w), 'MB', lim, True),
        (f'{w} MB, after work', 'speed', 'memory12', S, who(w), 'MB', lim, True),
        (f'{w} MB, work + 5 quiet minutes', 'memory', 'memory300', range(REST), who(w), 'MB', lim, True),
        (f'{w} MB, busy', 'memory', 'busy', range(REST, REST + BUSY), busy, 'MB', lim, True),
    ]
blocks = []
for name, k, op, rounds, f, unit, lim, vrel in ROWS:
    J = D[k]; t, t2 = T[len(J) - 1]; mid = st.mean if op == 'busy' else st.median
    level = {v: st.mean(mid([f(d, op, r, v) for r in rounds]) for d in J) for v in V}
    def stat(v, b):
        x = [mid([100 * (f(d, op, r, v) / f(d, op, r, b) - 1) if unit == '%' else f(d, op, r, v) - f(d, op, r, b) for r in rounds]) for d in J]
        e = st.stdev(x) / math.sqrt(len(x)); return st.mean(x), t * e, t2 * e
    c, ch, _ = stat('same', 'rel')
    print(f'{name}: v1.4.324 {level["rel"]:.1f}, main {level["main"]:.1f}, fix {level["fix"]:.1f}; control {c:+.2f} +-{ch:.2f}')
    serve_arm_busy = op == 'busy' and name.startswith('server') and not ssh and arch == 'arm64'
    may_miss = op == 'busy' and arch == 'arm64' and name.startswith('server')
    for base, limit in (('main', lim), ('rel', 'mem' if vrel else None)):
        m, h, h2 = stat('fix', base); L = max(2, .02 * level['rel']) if limit == 'mem' else limit
        verdict = 'reported'
        if L is not None and not serve_arm_busy: verdict = 'no answer' if abs(c) + ch >= L else 'pass' if m + h < L else 'NOT PASSED'
        # Without a pass a row blocks, except the busy rows named beforehand and memory rows left to the maintainer.
        if verdict == 'NOT PASSED': blocks.append(f'{name} against {base}: not passed')
        if verdict == 'no answer':
            must = unit != 'MB' or name in ('server MB, first start', 'server MB, later start') and not ssh and base == 'main'
            blocks += [f'{name} against {base}: no answer'] if must else []
            verdict += '' if must else ' (does not block, must be stated)' if may_miss else ' (maintainer decides)'
        if base == 'main' and m - h2 > 0 and not (ssh and unit == 'MB'): blocks.append(f'{name}: provably worse than main'); verdict += ', PROVABLY WORSE'
        if base == 'main' and not ssh and name in ('server MB, first start', 'server MB, later start') and m + h >= 0: blocks.append(f'{name}: not shown lower than main')
        print(f'    fix against {base:4} {m:+.2f} {unit} at most {m + h:+.2f} (limit {"-" if L is None else f"+{L:.1f}"}) [{m - h2:+.2f}, {m + h2:+.2f}] {verdict}')
    m, h, h2 = stat('main', 'rel'); print(f'    main against v1.4.324 {m:+.2f} {unit} [{m - h2:+.2f}, {m + h2:+.2f}]')
    if ssh and op == 'typingFlood': m, h, h2 = stat('fix', 'main'); print('    claim "typing faster than main over SSH":', 'yes' if m + h2 < 0 else 'no')
print('GROUP: ' + ('no blocker' if not blocks else 'BLOCKED\n  ' + '\n  '.join(blocks)))
