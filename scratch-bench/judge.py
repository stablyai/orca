#!/usr/bin/env python3
"""judge.py PLATFORM MACHINES WARM COLD WORK file... ; see RULE.md"""
import collections, json, random, sys
plat, machines, *planned = sys.argv[1], *map(int, sys.argv[2:6]); files = sys.argv[6:]
planned = dict(zip(('ready', 'cold', 'work'), planned)); ARMS = ['main', 'main2', 'fresh', 'old']
random.seed(20261229)
def refuse(why): print(f'{plat}: NO RESULT: {why}'); sys.exit(2)
if len(files) != machines: refuse(f'{len(files)} machine files, planned {machines}')
data, sizes = [], []
for f in files:
    rows = [json.loads(l) for l in open(f)]; plans = {r['plan']: r for r in rows if 'plan' in r}
    if {k: v['rounds'] for k, v in plans.items()} != planned: refuse(f'{f}: plan is not {planned}')
    sizes += [p['size'] for p in plans.values()]
    seen = {}
    for r in rows:
        if 'plan' in r: continue
        if not r.get('ok'): refuse(f'{f}: failed sample {r["arm"]} {r["mode"]} {r["round"]}: {r.get("error")}')
        k = (r['mode'], r['round'], r['arm'])
        if k in seen: refuse(f'{f}: duplicate {k}')
        seen[k] = r
    want = {(m, i, x) for m, n in planned.items() for i in range(n) for x in ARMS}
    if set(seen) != want: refuse(f'{f}: {len(want - set(seen))} samples missing, {len(set(seen) - want)} unplanned')
    data.append(seen)
def tm(v):
    v = sorted(v); c = len(v) // 5; v = v[c:len(v) - c]; return sum(v) / len(v)
def compare(mode, get, arm):
    per = [[(get(s[(mode, i, 'main')]), get(s[(mode, i, arm)])) for i in range(planned[mode])] for s in data]
    base = tm([a for m in per for a, _ in m]); d = [[b - a for a, b in m] for m in per]
    point = tm([x for m in d for x in m])
    b = sorted(tm([x for m in d for x in random.choices(m, k=len(m))]) for _ in range(2000))
    return base, point / base * 100, b[50] / base * 100, b[1949] / base * 100
rowsdef = [('ready warm, ms', 'ready', lambda r: r['ready_ms'], 1.5), ('ready cold, ms', 'cold', lambda r: r['ready_ms'], 2)]
for t in ('boot', 'after', 'end'): rowsdef.append((f'private {t}, MB', 'work', lambda r, t=t: r[t]['private'] / 1024, 1))
rowsdef += [('CPU to end, s', 'work', lambda r: r['end']['cpu'], 2), ('recorded commands, ms', 'work', lambda r: sum(r['covered'].values()), 2),
            ('other commands, ms', 'work', lambda r: sum(r['uncovered'].values()), 2)]
for t, l in (('boot', -10), ('after', -10), ('end', 0)): rowsdef.append((f'total {t}, MB', 'work', lambda r, t=t: r[t]['total'] / 1024, l))
result = {}
for arm in ('fresh', 'old'):
    print(f'\n## {plat}: {arm} against main\n\n| Row | main | change | 95% range | copy of main | verdict |\n|---|---|---|---|---|---|'); verdicts = []
    for name, mode, get, limit in rowsdef:
        base, p, lo, hi = compare(mode, get, arm); _, ap, alo, ahi = compare(mode, get, 'main2')
        al = 1 if name.startswith('total') else limit
        ok = hi <= limit if limit else hi < 0
        v = 'UNANSWERED (copy of main differs)' if alo < -al or ahi > al else 'PASS' if ok else 'FAIL' if lo > limit or (not limit and lo >= 0) else 'UNANSWERED'
        if v == 'PASS' and lo > 0: v = 'PASS, slower within limit'
        verdicts.append(v); print(f'| {name} | {base:.4g} | {p:+.2f}% | {lo:+.2f} to {hi:+.2f} | {alo:+.2f} to {ahi:+.2f} | {v} |')
    s = max((z[arm] / z['main'] - 1) * 100 for z in sizes); v = 'PASS' if s <= .1 else 'FAIL'; verdicts.append(v)
    print(f'| program size | {sizes[0]["main"]} | {s:+.3f}% | | | {v} |')
    result[arm] = 'PASS' if all(v.startswith('PASS') for v in verdicts) else 'FAIL' if any(v == 'FAIL' for v in verdicts) else 'UNANSWERED'
    print(f'\n{plat} {arm}: {result[arm]}')
print('\nEach command, change of trimmed mean (information only):')
for kind in ('covered', 'uncovered'):
    for c in data[0][('work', 0, 'main')][kind]:
        print(kind, c, *(f'{arm} {p:+.1f}% ({lo:+.1f} to {hi:+.1f})' for arm in ('fresh', 'old') for _, p, lo, hi in [compare('work', lambda r: r[kind][c], arm)]))
sys.exit(0 if result['fresh'] == 'PASS' else 1)
