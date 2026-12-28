"""Descriptive, no part of the rule: how often floods go wrong on each server, and whether the Bun daemon makes it likelier.
python3 -I servers.py <dir with paired-* jobs>... (searched one level deeper too). Intervals: whole jobs drawn again 10,000 times, 95%;
exact binomial if there are no cases at all."""
import collections, glob, json, os, random, sys
R = random.Random(1)
SERVERS = (('node-ab', 'Node'), ('bun-ab', 'Bun'), ('bun-daemon-ab', 'Bun + Bun daemon'))
KINDS = ('lasting', 'froze', 'unfinished')
data = collections.defaultdict(list)
for root in sys.argv[1:]:
    for j in sorted(glob.glob(root + '/paired-*') + glob.glob(root + '/*/paired-*')):
        mode = os.path.basename(j).split('-', 1)[1].rsplit('-', 1)[0]
        c = {a: collections.Counter() for a in ('old', 'new')}
        for d in glob.glob(j + '/[0-9]*-*'):
            try:
                n = [x for x in json.load(open(d + '/results.json'))['results'] if 'paired flood' in x['step']][0]['notes']
            except (OSError, IndexError, ValueError):
                continue
            if len(n.get('meters') or []) != 120:
                continue
            h, ends = c[d.rsplit('-', 1)[1]], {b['at'] for b in n['bad'] if b['froze']}
            h['floods'] += 120
            h['unfinished'] += len(ends)
            h['lasting'] += sum(bool(b['later']) for b in n['bad'])
            h['froze'] += sum(i in ends or (m or {}).get('seenGap', (m or {}).get('gap', 0)) > 1000 for i, m in enumerate(n['meters']))
        data[mode].append(c)
rate = lambda js, a, k: sum(j[a][k] for j in js) / max(1, sum(j[a]['floods'] for j in js))
draw = lambda js: R.choices(js, k=len(js))
ends = lambda v: (sorted(v)[int(len(v) * 0.025)], sorted(v)[int(len(v) * 0.975)])
for a, name in (('old', 'WITHOUT the PRs'), ('new', 'WITH the PRs')):
    print(name)
    for mode, server in SERVERS:
        js = [j for j in data[mode] if j[a]['floods']]
        n, out = sum(j[a]['floods'] for j in js), []
        for k in KINDS:
            c = sum(j[a][k] for j in js)
            lo, hi = ends([rate(draw(js), a, k) for _ in range(10000)]) if c else (0, 1 - 0.05 ** (1 / max(1, n)))
            out.append(f'{k} {c} = {c / max(1, n):.2%} ({lo:.2%} to {hi:.2%})')
        print(f'  {server:17} {len(js)} jobs, {n} floods: ', ' | '.join(out))
    for x, y in (('bun-daemon-ab', 'bun-ab'), ('bun-daemon-ab', 'node-ab')):
        for k in KINDS:
            p, q = data[x], data[y]
            if not sum(j[a][k] for j in q):
                print(f'  {k}: Bun + Bun daemon against {dict(SERVERS)[y]}: no case to compare with')
                continue
            lo, hi = ends([rate(draw(p), a, k) / (rate(draw(q), a, k) or 1e-9) for _ in range(10000)])
            print(f'  {k}: Bun + Bun daemon {rate(p, a, k) / rate(q, a, k):.2f} times {dict(SERVERS)[y]} ({lo:.2f} to {hi:.2f})')
