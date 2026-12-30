"""Judges part 2 of pairs-rule-asks4.txt: python3 -I asktime.py <dir with the jobs> [bun-daemon: part 3]"""
import collections, glob, json, os, statistics as st, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from exact_t import ends
good = []
for mode, want in ((('bun-daemon-ab', 48),) if 'bun-daemon' in sys.argv[2:] else (('node-ab', 8), ('bun-ab', 16))):
    jobs, t = sorted(glob.glob(f'{sys.argv[1]}/asktime*-{mode}-*')), collections.Counter()
    assert len(jobs) == want, f'{mode}: {len(jobs)} jobs'
    ratio = []
    for job in jobs:
        ms = collections.defaultdict(list)
        for d in sorted(glob.glob(job + '/[0-9]-*')):
            arm = d.rsplit('-', 1)[1]
            r = json.load(open(d + '/results.json'))['results']
            proof = [x for x in r if x['step'] in ('this app with this server', 'still the same server')]
            assert len(proof) == 2 and all(x['ok'] for x in proof) and proof[0]['notes']['pid'] == proof[1]['notes']['pid'], f'void: {d}'
            assert mode != 'bun-daemon-ab' or all((x['notes']['server'], x['notes']['daemon']) == ('bun', 'bun') for x in proof), f'void, not Bun: {d}'
            n, = [x['notes'] for x in r if 'paired flood' in x['step']]
            dead = sum(b['froze'] for b in n['bad'])
            assert len(n['starts']) == 60 == len(n['lines']) == len(n['pos']) == len(n['ms']) + dead and n['checks']['repeats']['repeats'] == n['checks']['missing']['missing'] == 1, f'void: {d}'
            ms[arm] += n['ms'] + [25000] * dead
            t[arm, 'floods'] += 60; t[arm, 'unfinished'] += dead
            for q, w in zip(n['lines'], n['pos']):
                for k, v in (('repeats', q[1] + w[6] + w[13]), ('missing', q[2] + w[7]), ('changed', q[3])): t[arm, k] += v > 0
        assert len(ms['main']) == len(ms['both']) == 120, f'void: {job}'
        ratio.append(st.mean(ms['both']) / st.mean(ms['main']) - 1)
    m, lo, hi = ends(ratio)
    ok = [hi <= 0.05, *(t['both', k] == 0 for k in ('unfinished', 'missing', 'changed'))]
    good += ok
    print('pass' if ok[0] else 'MISS', mode, f'output time {m:+.2%} ({lo:+.2%} to {hi:+.2%}) over {len(ratio)} jobs')
    print('pass' if all(ok[1:]) else 'MISS', mode, 'floods with faults', {f'{a} {k}': v for (a, k), v in t.items()})
print('PASS' if all(good) else 'MISSED')
