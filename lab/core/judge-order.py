"""RULE-order.md as code: judge-order.py DIR (probe-N/K-side/results.json)."""
import glob, json, sys
runs = {}
for d in range(1, 5):
    for f in glob.glob(f'{sys.argv[1]}/probe-{d}/*/results.json'):
        r = json.load(open(f))
        if all(r['steps'].get(s, {}).get('ok') for s in ('start', 'rest', 'work', 'rest after work')): runs.setdefault(d, {})[r['side']] = r
        else: print('lost', d, r['side'], {k: v.get('error') for k, v in r['steps'].items() if not v['ok']})
S = ('bun', 'list', 'bun-one', 'list-one')
def core(n):
    o = {'code': 0, 'read-only': 0, 'writable': 0, 'other files': 0}
    for k, (rss, pss, dirty) in n['coreMaps'].items():
        name, perm = k.rsplit(' ', 1)
        o['other files' if name != 'program' else 'code' if 'x' in perm else 'writable' if 'w' in perm else 'read-only'] += (pss - dirty) / 1024
    return o
for st in ('rest', 'work', 'rest after work'):
    print('\n--', st)
    for d, g in sorted(runs.items()):
        for s in S:
            if s in g:
                n = g[s]['steps'][st]['n']; m = n if 'coreMaps' in n else n['reads'][-1]
                print(f"{d} {s:9} whole {n['total']:7.1f} own {n['own']:6.1f} file {n['file']:6.1f} | core own {n['by']['core']['own']:6.1f} file {n['by']['core']['file']:6.1f} |", ' '.join(f'{k} {v:.1f}' for k, v in core(m).items()))
got = {d: round(g['bun']['steps']['rest after work']['n']['file'] - g['list']['steps']['rest after work']['n']['file'], 1) for d, g in runs.items() if 'bun' in g and 'list' in g}
print('\nfile pages removed by the list, rest after work:', got)
print('VERDICT', 'bar met' if len(got) == 4 and min(got.values()) >= 120 else 'bar not met: closed for memory')
