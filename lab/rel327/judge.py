#!/usr/bin/env python3
"""judge.py <dir of artifacts>...  floods (rule C) per architecture, then memory and connect times (rule D). Run with -I."""
import collections, glob, json, math, os, sys

FLOODS = 60


def fisher(a, n, b, m):
    """One-sided: chance of at least `a` bad of n when both sides are alike."""
    k, t = a + b, n + m
    return sum(math.comb(n, x) * math.comb(m, k - x) for x in range(a, min(n, k) + 1)) / math.comb(t, k)


sessions, table = collections.defaultdict(list), []
for root in sys.argv[1:]:
    for f in sorted(glob.glob(root + '/**/results.json', recursive=True)):
        job = os.path.relpath(f, root).split('/')[0]
        arch = job.split('-')[0]
        got = json.load(open(f))
        for r in got['results']:
            n = r['notes']
            if r['step'].startswith('paired flood'):
                arm = got['mode'].split('-')[0]
                bad = {b['at']: b for b in n.get('bad', [])}
                odd = {o['at']: o for o in n.get('odd', [])}
                lines = n.get('lines', [])
                fault = {i for i, l in enumerate(lines) if l[1] + l[2] + l[3]} | set(bad)
                stay = {i for i, b in bad.items() if b.get('later')} | {
                    i for i, o in odd.items() if o.get('later') and sum(o['later'].values())
                }
                sessions[arch, arm].append(
                    dict(job=job, where=os.path.dirname(f)[-8:], floods=len(lines), fault=len(fault), stay=len(stay),
                         frozen=n.get('freezes'), repeats=sum(l[1] for l in lines), missing=sum(l[2] for l in lines),
                         changed=sum(l[3] for l in lines), ms=sorted(n['ms'])[len(n['ms']) // 2] if n.get('ms') else None,
                         host=n.get('host'), error=r.get('error', '')[:120]))
            for k in ('connectMs', 'readyMs', 'serverMb', 'daemonMb'):
                if k in n and not r['step'].startswith('paired'):
                    table.append((job, r['step'][:70], k, n[k], n.get('server')))
            for k in ('idle', 'afterWork'):
                if k in n:
                    table.append((job, 'memory ' + k, 'server+daemon MB', (n[k]['serverMb'], n[k]['daemonMb']), n[k]['server']))
for (arch, arm), l in sorted(sessions.items()):
    for s in l:
        print(arch, arm, s)
for arch in sorted({a for a, _ in sessions}):
    b, n = sessions[arch, 'bun'], sessions[arch, 'node']
    whole = all(s['floods'] == FLOODS for s in b + n) and len(b) == len(n) == 4
    print('==', arch, 'complete' if whole else f'INCOMPLETE: {len(b)} bun and {len(n)} node sessions')
    for k in ('fault', 'stay'):
        x, y = sum(s[k] for s in b), sum(s[k] for s in n)
        nb, nn = sum(s['floods'] for s in b), sum(s['floods'] for s in n)
        if nb and nn:
            p = fisher(x, nb, y, nn)
            print(f'   floods with {k}: bun {x}/{nb}, node {y}/{nn}, p={p:.3f}', 'BLOCKED' if p < 0.05 else 'ok')
print()
for t in table:
    print(*t, sep=' | ')
