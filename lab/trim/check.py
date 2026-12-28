# LAB ONLY. python3 -I check.py <trim log> <result.jsonl>
import json, sys, statistics as st
trims = [(int(a), float(b), float(c)) for a, b, c in (l.split() for l in open(sys.argv[1]))]
rows = [json.loads(l) for l in open(sys.argv[2])]
print([r for r in rows if 'err' in r] or 'no errors')
for v in dict.fromkeys(r['v'] for r in rows if r['op'] == 'up'):
    ups = [r for r in rows if r['op'] == 'up' and r['v'] == v]
    n, late, pause, left = 0, 0, [], []
    for u in ups:
        ready = u['at'] + u['start']
        mine = [t for t in trims if t[0] == u['pid'] and t[1] >= u['at'] and t[1] < ready + 30000]
        n += bool(mine); late += sum(t[2] > ready for t in mine)
        pause += [t[2] - t[1] for t in mine]; left += [ready - t[2] for t in mine]
    print(v, 'starts', len(ups), 'with a start trim', n, 'ended after ready', late, 'pause ms median/max', pause and (round(st.median(pause), 1), round(max(pause), 1)), 'least time left before ready ms', left and round(min(left)))
    keys = [r for r in rows if r['op'] == 'key' and r['v'] == v]
    if keys:
        ks = sorted(k['ms'] for k in keys)
        print('  slow typing: keys', len(ks), 'median', st.median(ks), 'p99', ks[int(.99 * len(ks))], 'max', ks[-1])
        for who, pid in (('server', keys[0]['pid']), ('daemon', keys[0]['daemon'])):
            for t in (t for t in trims if t[0] == pid and t[1] > keys[0]['at']):
                hit = [k['ms'] for k in keys if k['at'] <= t[2] and k['at'] + k['ms'] >= t[1]]
                print(f'  {who} idle trim {(t[1] - keys[0]["at"]) / 1000:.0f} s in, took {t[2] - t[1]:.1f} ms, keys waiting then: {hit}')
hidden = set(open(sys.argv[1] + '.hidden').read().split())
print('old: servers that loaded the addon without the function', sum(str(r['pid']) in hidden for r in rows if r['op'] == 'up' and r['v'] == 'old'))
