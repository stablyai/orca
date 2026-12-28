"""Judges the forced case of pairs-rule-drop.txt: python3 -I forced.py <dir with the jobs> [--trial]"""
import collections, glob, json, os, sys
DIR, TRIAL = sys.argv[1], '--trial' in sys.argv
ARMS, FIXED = ('main', 'fix', 'oldapp', 'oldserver'), ('fix', 'oldapp')
t = collections.Counter()
seen = collections.Counter()
events = collections.defaultdict(list)
for mode in ('node-ab', 'bun-ab', 'bun-daemon-ab'):
    jobs = sorted(glob.glob(f'{DIR}/*forced-{mode}-*'))
    assert TRIAL or len(jobs) == 4, f'{mode}: {len(jobs)} jobs'
    for job in jobs:
        ds = sorted(glob.glob(job + '/[0-9]-*'))
        assert sorted(d.rsplit('-', 1)[1] for d in ds) == sorted(ARMS), f'void: {job}'
        for d in ds:
            arm = d.rsplit('-', 1)[1]
            r = json.load(open(d + '/results.json'))['results']
            proof = [x for x in r if x['step'] in ('this app with this server', 'still the same server')]
            assert len(proof) == 2 and all(x['ok'] for x in proof), f'void: {d}'
            n, = [x['notes'] for x in r if 'paired flood' in x['step']]
            size = len(n['starts'])
            assert (TRIAL or size == 45) and size == len(n['lines']) == len(n['pos']) and len(n['asked']) == size // 3, f'void: {d}'
            t[arm, 'floods'] += size
            assert n['checks']['repeats']['repeats'] == n['checks']['missing']['missing'] == 1, f'void: {d}'
            for q, w in zip(n['lines'], n['pos']):
                for k, v in zip(('repeats', 'missing', 'changed'), (q[1] + w[6], q[2] + w[7], q[3])):
                    t[arm, k] += v > 0
                    t[arm, mode, k] += v > 0
                t[arm, 'of these at the end'] += sum(q[1:4]) > 0
                for k, v in zip(('pictures', 'across', 'shown', 'gaps', 'blocks', 'joints read'), w):
                    t[arm, k] += v
                t[arm, mode, 'pictures'] += w[0]
                t[arm, mode, 'across'] += w[1]
            for q in n['queries']:
                for k, v in zip(('reached the app: status', 'attributes', 'answered by its terminal: status', 'attributes ', 'held and already in a picture: status', 'attributes  '), q):
                    t[arm, k] += v
            t[arm, 'unfinished'] += sum(b['froze'] for b in n['bad'])
            for a in n['asked']:
                w = a.split(' ', 4)
                t[arm, 'queries'] += 11
                t[arm, 'answers'] += int(w[1]) if len(w) > 1 else 0
                t[arm, 'answers: status'] += int(w[3]) if len(w) > 3 else 0
                bad = len(w) < 5 or w[0] != '11' or w[1] != '11' or w[4] != "b''"
                t[arm, 'floods with a wrong count of answers'] += bad
                if bad: print('  ANSWERS', os.path.basename(job), os.path.basename(d), a)
            for o in n['odd']:
                seen[arm] += 1
                if arm in FIXED or seen[arm] <= 5: print('  ODD', os.path.basename(job), os.path.basename(d), json.dumps(o)[:500])
            ev = [x for x in r if x['step'].startswith('event during')]
            assert len(ev) == 5, f'void: {d} has {len(ev)} events'
            for x in ev:
                events[arm, x['step'].split(': ')[1]].append(x['ok'])
                if not x['ok']: print('  EVENT', os.path.basename(job), os.path.basename(d), x['step'], json.dumps(x['notes'])[:900], x.get('error'))
for a in ARMS:
    for mode in ('node-ab', 'bun-ab', 'bun-daemon-ab'): print(a, mode, {k[2]: v for k, v in t.items() if k[:2] == (a, mode) and len(k) == 3})
    print(a, {k[1]: v for k, v in t.items() if k[0] == a and len(k) == 2}, {e: f'{sum(v)}/{len(v)}' for (x, e), v in events.items() if x == a})
checks = {'repeats are common on main (at least 20 floods)': t['main', 'repeats'] >= 20}
for a in FIXED:
    for k in ('repeats', 'missing', 'changed', 'across', 'floods with a wrong count of answers', 'unfinished'):
        checks[f'{a}: no {k}'] = t[a, k] == 0
    checks[f'{a}: new output shown after every event'] = all(all(v) for (x, e), v in events.items() if x == a)
for k, v in checks.items(): print('pass' if v else 'MISS', k)
print('PASS' if all(checks.values()) else 'MISSED')
