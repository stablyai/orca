# timeline.py <requests.log> <out.json>: a recording as [ms since the server's start, poll|use|key, ms until its answer]
import json, sys
FLOW = {'13', '16', '20'}
rows = [l.split() for l in open(sys.argv[1])]
rows = sorted((float(a), k, n, d) for a, k, n, d in rows)
t0, out, wait = rows[0][0], [], {}
for t, k, n, d in rows:
    if k == 'trim': continue
    if k.startswith('binary'):
        code = n.split('-')[1] if n.split('-')[0] == '116' else n.split('-')[3]
        if k.endswith('use') and code not in FLOW: out.append([t, 'key' if code == '7' else 'use', 0])
    elif k.endswith('-end'):
        i = wait.get((n, round(t - float(d))))
        # An open subscription or long poll is nobody waiting.
        if i is not None: out[i][2] = float(d) if float(d) < 60000 else 0
    else:
        wait[(n, round(t))] = len(out)
        out.append([t, 'poll' if k.endswith('exempt') or k.startswith('watcher') else 'use', 0])
json.dump([[round(t - t0, 1), k, d] for t, k, d in out], open(sys.argv[2], 'w'), separators=(',', ':'))
last = rows[-1][0] - t0
print('minutes %.1f' % (last / 6e4), {k: sum(o[1] == k for o in out) for k in ('poll', 'use', 'key')}, 'answered', sum(o[2] > 0 for o in out))
