"""RULE.md as code: judge.py DIR (one folder per runner, each with N-side/results.json)."""
import glob, json, math, os, sys
T = {9: 2.262, 10: 2.228, 11: 2.201}
STATES = ('rest', 'work', 'rest after work')
LIMIT = {'rest': 5, 'work': -40, 'rest after work': -40}
mean = lambda v: sum(v) / len(v)
def ci(v):
    m = mean(v); h = T[len(v) - 1] * math.sqrt(sum((x - m) ** 2 for x in v) / (len(v) - 1) / len(v)); return m, m - h, m + h
fmt = lambda v: '%+8.1f [%+.1f, %+.1f]' % ci(v)
def pick(r, state, key):
    n = r['steps'][state]['n']
    for k in key.split('.'): n = n.get(k, {}) if isinstance(n, dict) else n
    return n if isinstance(n, (int, float)) else 0
verdicts = {}
for prof in ('new', 'large'):
    runs, bad = {}, []
    for d in sorted(glob.glob(f'{sys.argv[1]}/core-{prof}-*')):
        got = {}
        for f in glob.glob(f'{d}/*/results.json'):
            r = json.load(open(f))
            if all(r['steps'].get(s, {}).get('ok') for s in ('start', *STATES)): got[r['side']] = r
            else: bad.append((os.path.basename(d), r['side'], [(k, v.get('error', '')[:160]) for k, v in r['steps'].items() if not v['ok']]))
        if set(got) == {'main', 'main2', 'elec', 'bun'}: runs[os.path.basename(d)] = got
    print(f'\n===== {prof}: {len(runs)} complete runners'); [print('  lost', b) for b in bad]
    if len(runs) < 10: verdicts[prof] = 'unanswered (fewer than 10 complete runners)'; continue
    def diff(state, key, a): return [pick(g[a], state, key) - (pick(g['main'], state, key) + pick(g['main2'], state, key)) / 2 for g in runs.values()]
    def ctl(state, key): return [pick(g['main2'], state, key) - pick(g['main'], state, key) for g in runs.values()]
    def table(state, keys):
        for k in keys:
            print(f'  {k:28}', *('%s %7.1f ' % (s, mean([pick(g[s], state, k) for g in runs.values()])) for s in ('main', 'main2', 'elec', 'bun')), '| bun-main', fmt(diff(state, k, 'bun')), '| elec-main', fmt(diff(state, k, 'elec')), '| control', fmt(ctl(state, k)))
    ok, control = True, True
    for s in STATES:
        print(f'-- {s} (MB)'); table(s, ('total', 'own', 'file', 'swap'))
        kinds = sorted({k for g in runs.values() for r in g.values() for k in r['steps'][s]['n']['by']})
        for k in kinds: print(f'     {k:36}', *('%s %s+%s ' % (x, *(round(mean([r['steps'][s]['n']['by'].get(k, {}).get(q, 0) for g in runs.values() for r in [g[x]]]), 1) for q in ('own', 'file'))) for x in ('main', 'elec', 'bun')))
        hi = ci(diff(s, 'total', 'bun'))[2]; passed = hi <= LIMIT[s]; ok &= passed
        c = ci(ctl(s, 'total')); control &= not (abs(c[0]) > 10 and (c[1] > 0 or c[2] < 0))
        print(f'  limit {LIMIT[s]:+} MB, upper end {hi:+.1f}:', 'met' if passed else 'not met')
    print('-- responsiveness and CPU, not part of the verdict')
    for g in runs.values():
        for r in g.values():
            k = sorted(x if x >= 0 else 5000 for x in r['steps']['work']['n']['keys']); r['steps']['work']['n'].update(keyP50=k[len(k) // 2], keyP95=k[int(len(k) * .95)], keyMax=k[-1])
    table('start', ('windowMs', 'coreMs', 'usableMs')); table('work', ('main.maxMs', 'main.over50', 'core.p50', 'core.p95', 'core.maxMs', 'core.failed', 'keyP50', 'keyP95', 'keyMax', 'undrawn', 'cpuS'))
    verdicts[prof] = 'unanswered (control differs)' if not control else 'worth it' if ok else 'not worth it for memory'
print('\nVERDICT', verdicts, '->', 'worth it' if set(verdicts.values()) == {'worth it'} else 'not worth it for memory')
