"""judge-slow.py ROWS: RULE-app.md part 3."""
import json, statistics as S, sys
T = {4: 3.182, 5: 2.776, 6: 2.571, 7: 2.447, 8: 2.365}
rows = [json.loads(l) for l in open(sys.argv[1])]
def iv(x): m = S.mean(x); h = T[len(x)] * S.stdev(x) / len(x) ** .5; return m, m - h, m + h
for lim in ('100', '300'):
    rs, bad = {}, []
    for r in rows:
        l, n, arm = r['name'].split('-')
        if l != lim: continue
        prog = 'node' if arm.startswith('node') else 'orca-runtime'
        if r.get('failed') or r['real'] != prog or max(map(float, r['left'].split())) >= 1: bad.append(r)
        else: rs.setdefault(n, {})[arm] = r
    full = [a for a in rs.values() if len(a) == 4]
    print(f'== {lim} reads a second: {len(full)} complete rounds, {len(bad)} bad', bad or '')
    if len(full) < 4: print('NO ANSWER'); continue
    ok = len(full) == 8 or lim == '300'
    b = [a[k]['ready'] for a in full for k in ('bun', 'bun2')]; n = [a[k]['ready'] for a in full for k in ('node', 'node2')]
    print(f'start, all: node {sorted(n)}  bun {sorted(b)}'); ok &= max(b) < 4000
    print('every Bun start under 4 s:', max(b) < 4000)
    for name, g in (('start', lambda r: r['ready']), ('start and first terminal', lambda r: r['ready'] + r['open'])):
        v = [{k: g(r) for k, r in a.items()} for a in full]
        d = iv([(x['bun'] + x['bun2'] - x['node'] - x['node2']) / 2 for x in v]); c = iv([(x['node2'] - x['node'] + x['bun2'] - x['bun']) / 2 for x in v])
        nm = S.mean([(x['node'] + x['node2']) / 2 for x in v]); l = max(20, nm / 10)
        w = 'UNANSWERED (noise)' if max(-c[1], c[2]) > l else 'WORSE' if d[1] > l else 'not worse' if d[2] <= l else 'UNANSWERED'
        ok &= w == 'not worse'
        print(f'{name}: node {nm:.0f} ms, bun {nm + d[0]:.0f} ms, diff {d[0]:+.0f} [{d[1]:+.0f}, {d[2]:+.0f}], no-change {c[0]:+.0f} [{c[1]:+.0f}, {c[2]:+.0f}], limit {l:.0f}: {w}')
    print('>>', ('PASS' if ok else 'NO PASS') if lim == '100' else 'shown, not judged')
