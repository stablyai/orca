#!/usr/bin/env python3
"""judge2.py PLATFORM MACHINES PLAN_JSON file... ; see RULE-2.md. PLAN: {"part": {"mode","rounds","block","arms"}}"""
import json, random, sys
plat, machines, plan, files = sys.argv[1], int(sys.argv[2]), json.loads(sys.argv[3]), sys.argv[4:]
random.seed(20261230)
def refuse(why): print(f'{plat}: NO RESULT: {why}'); sys.exit(2)
if len(files) != machines: refuse(f'{len(files)} machine files, planned {machines}')
data, sizes = [], []
for f in files:
    parts, cur = {}, None
    for r in map(json.loads, open(f)):
        if 'plan' in r:
            if r['part'] in parts: refuse(f'{f}: part {r["part"]} twice')
            cur = parts[r['part']] = {}; w = plan.get(r['part'])
            if not w or (r['plan'], r['rounds'], r['block'], r['arms']) != (w['mode'], w['rounds'], w['block'], w['arms']): refuse(f'{f}: {r["part"]} is not as planned')
            sizes.append(r['size']); continue
        if not r.get('ok'): refuse(f'{f}: failed sample {r["arm"]} {r["mode"]} {r["round"]}: {r.get("error")}')
        k = (r['round'], r['arm'])
        if k in cur: refuse(f'{f}: duplicate {k}')
        cur[k] = r
    if set(parts) != set(plan): refuse(f'{f}: parts {sorted(parts)}')
    for p, w in plan.items():
        want = {(i, x) for i in range(w['rounds']) for x in w['arms']}
        if set(parts[p]) != want: refuse(f'{f}: {p}: {len(want - set(parts[p]))} samples missing')
    data.append(parts)
def tm(v):
    v = sorted(v); c = len(v) // 5; v = v[c:len(v) - c]; return sum(v) / len(v)
def compare(part, get, arm, ref):
    w = plan[part]; size = w['block'] or 1; base, blocks = [], []
    for m in data:
        s = m[part]; base += [get(s[(i, ref)]) for i in range(w['rounds'])]
        blocks.append([[get(s[(i, arm)]) - get(s[(i, ref)]) for i in range(b, min(b + size, w['rounds']))] for b in range(0, w['rounds'], size)])
    base = tm(base); point = tm([x for m in blocks for b in m for x in b])
    boot = sorted(tm([x for m in blocks for b in random.choices(m, k=len(m)) for x in b]) for _ in range(2000))
    return base, point / base * 100, boot[50] / base * 100, boot[1949] / base * 100
show = lambda t: f'{t[1]:+.2f}% ({t[2]:+.2f} to {t[3]:+.2f})'
ready = lambda r: r['ready_ms']
def commands(part, arms):
    get = lambda c, i, j: lambda r: sum(sum(v[i:j]) / len(v[i:j]) for n, v in r['calls'].items() if c in (None, n))
    print(f'\n| {part}: ms per call | main | ' + ' | '.join(f'{a}, {w} call' for a in arms for w in ('first', 'later')) + ' |\n' + '|---' * (2 + 2 * len(arms)) + '|')
    for c in [None, *data[0][part][(0, 'main')]['calls']]:
        print(f'| {c or "all"} | {compare(part, get(c, 1, 6), "main", "main")[0]:.2f} | ' + ' | '.join(show(compare(part, get(c, i, j), a, 'main')) for a in arms for i, j in ((0, 1), (1, 6))) + ' |')
if 'copies' in plan:
    ok = True
    print(f'\n## {plat}: calibration')
    for a in plan['copies']['arms'][1:]:
        t = compare('copies', ready, a, plan['copies']['arms'][0]); good = -1 <= t[2] and t[3] <= 1; ok &= good
        print(f'- repaired method, copy {a}: {show(t)} {"agrees" if good else "DIFFERS"}')
    print(f'- old method, cp against compiler-written: {show(compare("oldway", ready, "copied", "built"))}')
    commands('commands', plan['commands']['arms'][1:])
    print(f'\n{plat} calibration: {"PASS" if ok else "FAIL"}'); sys.exit(0 if ok else 1)
quick = lambda r: sum(v for n, v in r['uncovered'].items() if n != 'diagnostics memory')
rows = [('ready warm, ms', 'warm', ready, 1.5), ('ready cold, ms', 'cold', ready, 2)]
for t in ('boot', 'after', 'end'): rows.append((f'private {t}, MB', 'work', lambda r, t=t: r[t]['private'] / 1024, 1))
rows += [('CPU to end, s', 'work', lambda r: r['end']['cpu'], 2), ('recorded commands, ms', 'work', lambda r: sum(r['covered'].values()), 2),
         ('other commands, ms', 'work', lambda r: sum(r['uncovered'].values()), 2), ('other commands without diagnostics memory, ms', 'work', quick, 1),
         ('quick commands, later calls, ms', 'commands', lambda r: sum(sum(v[1:]) / 5 for v in r['calls'].values()), 1)]
for t, l in (('boot', -10), ('after', -10), ('end', 0)): rows.append((f'total {t}, MB', 'work', lambda r, t=t: r[t]['total'] / 1024, l))
print(f'\n## {plat}: fresh against main\n\n| Row | main | change (95% range) | copy of main | verdict |\n|---|---|---|---|---|'); verdicts = []
for name, part, get, limit in rows:
    t, c = compare(part, get, 'fresh', 'main'), compare(part, get, 'main2', 'main'); al = 1 if name.startswith('total') else limit
    ok = t[3] <= limit if limit else t[3] < 0
    v = 'UNANSWERED (copy of main differs)' if c[2] < -al or c[3] > al else 'PASS' if ok else 'FAIL' if t[2] > limit or (not limit and t[2] >= 0) else 'UNANSWERED'
    if v == 'PASS' and t[2] > 0: v = 'PASS, slower within limit'
    verdicts.append(v); print(f'| {name} | {t[0]:.4g} | {show(t)} | {show(c)} | {v} |')
s = max((z['fresh'] / z['main'] - 1) * 100 for z in sizes); v = 'PASS' if s <= .1 else 'FAIL'; verdicts.append(v)
print(f'| program size, bytes | {sizes[0]["main"]} | {s:+.3f}% | | {v} |')
r = 'PASS' if all(v.startswith('PASS') for v in verdicts) else 'FAIL' if 'FAIL' in verdicts else 'UNANSWERED'
print(f'\n{plat}: {r}')
commands('commands', ['main2', 'fresh'])
sys.exit(0 if r == 'PASS' else 1)
