"""Judges points 3, 4 and 5 of health-rule.txt: python3 -I health.py <dir with 16 switch-* jobs> [--trial]. Stops on incomplete data."""
import collections, glob, json, math, os, re, statistics as st, sys
TRIAL = '--trial' in sys.argv
jobs = sorted(glob.glob(sys.argv[1] + '/*switch-*' if not TRIAL else sys.argv[1] + '/*-ab-*'))
assert TRIAL or len(jobs) == 16, f'{len(jobs)} jobs, not 16'
waits, frozen, ends = [], {'old': [], 'new': []}, {'old': [], 'new': []}
stamp = lambda l: float(l.split(' ', 1)[0])
for j in jobs:
    w = {'old': [], 'new': []}
    for d in sorted(glob.glob(j + '/[0-9]*-*')):
        arm, kind = d.rsplit('-', 1)[1], open(d + '/kind.txt').read().strip()
        steps = [x for x in json.load(open(d + '/results.json'))['results'] if x['step'].startswith('switch while')]
        assert len(steps) == 1, f'void: {d}'
        ok, n = steps[0]['ok'], steps[0]['notes']
        if kind == 'stuck:':
            assert 'frozen' in n and 'state' in n, f'void: {d} was not frozen'
            at = float(n['frozen'].split()[0])
            said = [stamp(l) - at for l in open(d + '/marks-app.txt', errors='replace') if 'process is live but is not answering' in l and stamp(l) > at]
            good = ok and '(stopped)' in n['state'] and bool(said) and n['whileFrozen'] != 'answer' and n.get('backMs', 1e9) <= 90000 and n.get('server') == 'bun'
            frozen[arm].append((good, d, round(said[0], 1) if said else None, n.get('backMs')))
        elif kind == '':
            H = [l.rstrip('\n').split(' ', 2) for l in open(d + '/marks-host.txt', errors='replace')]
            H = [(float(a[0]), a[2]) for a in H if len(a) > 2 and a[1] == 'PORT']
            closed = next(t for t, x in H if x == 'closed')
            opened = next(t for t, x in H if x == 'open' and t > closed)
            P = json.load(open(d + '/marks-page.json'))
            click = [t for t, x in P if x.strip() == 'click Connect'][-1]
            w[arm].append(next(t for t, x in P if 'Connected' in x and t > click) / 1000 - opened)
            # The counter check of this step isn't a point; its file can be read empty between two writes.
            ends[arm].append((n.get('server') == 'bun' and not n['edit']['lost'] and n.get('ticks', 0) != 0, d))
    assert TRIAL or (len(w['old']) == len(w['new']) == 6 and sum(d.startswith(j) for a in frozen.values() for _, d, *_ in a) == 8), f'void job {j}'
    waits.append((w['new'], w['old']))
df = sum(len(g) - 1 for j in waits for g in j)
var = sum((x - st.mean(g)) ** 2 for j in waits for g in j for x in g) / df
z = 1.644854
t = z + (z**3 + z) / (4 * df) + (5 * z**5 + 16 * z**3 + 3 * z) / (96 * df * df)
diff = st.mean(st.mean(a) - st.mean(b) for a, b in waits)
half = t * math.sqrt(var * sum(1 / len(a) + 1 / len(b) for a, b in waits)) / len(waits)
every = {a: [x for j in waits for x in j[i]] for i, a in enumerate(('new', 'old'))}
late = {a: sum(x > st.median(j[1]) + 0.8 for j in waits for x in j[i]) for i, a in enumerate(('new', 'old'))}
p3, p4, p5 = diff + half <= 0.15, all(x[0] for x in frozen['new']), all(x[0] for x in ends['new'])
print(f"{'pass' if p3 else 'MISS'}  3  wait of plain switches: {diff:+.3f} s, 90% interval {diff - half:+.3f} to {diff + half:+.3f}, limit +0.15; medians {st.median(every['new']):.2f} with, {st.median(every['old']):.2f} without; delayed {late['new']} of {len(every['new'])} with, {late['old']} of {len(every['old'])} without")
for a, name in (('new', 'with'), ('old', 'without')):
    f = frozen[a]
    print(f"{('pass' if p4 else 'MISS') if a == 'new' else 'info'}  4  frozen server {name} the fix: {sum(x[0] for x in f)} of {len(f)}; first said after {st.median(x[2] for x in f if x[2] is not None):.1f} s, answers again after {st.median(x[3] for x in f if x[3]) / 1000:.1f} s", *[x for x in f if not x[0]])
    e = ends[a]
    print(f"{('pass' if p5 else 'MISS') if a == 'new' else 'info'}  5  ends on the Bun server with the edit kept, {name}: {sum(x[0] for x in e)} of {len(e)}", *[x for x in e if not x[0]])
print('PASSED' if p3 and p4 and p5 else 'NOT PASSED')
