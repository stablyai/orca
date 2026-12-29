"""Judges pairs-rule-mixed.txt pairs-rule-lines.txt or pairs-rule-drop.txt: python3 -I pairs.py <mixed|lines|drop> <dir with the jobs> [--trial]"""
import collections, glob, json, math, os, statistics as st, sys
KIND, DIR, TRIAL = sys.argv[1], sys.argv[2], '--trial' in sys.argv
MIXED = KIND == 'mixed'
BASE = 'plain' if MIXED else 'old'
OTHERS = ('newhost', 'newapp') if MIXED else ('new',)
SERVERS = {'node-ab': 18, 'bun-daemon-ab': 18} if MIXED else {'node-ab': 8, 'bun-ab': 8, 'bun-daemon-ab': 16 if '--five' in sys.argv else 8}
MEASURES = ('unfinished', 'lasting', 'froze')
floods = collections.Counter()
still = collections.defaultdict(list)
missing = collections.Counter()
lost = {}
total = collections.Counter()
jobs = collections.defaultdict(list)
for mode, want in SERVERS.items():
    parts = sorted(glob.glob(f'{DIR}/{KIND}-{mode}-*'))
    assert TRIAL or len(parts) == want, f'{mode}: {len(parts)} jobs'
    for p in parts:
        job = {a: collections.defaultdict(list) for a in (BASE, *OTHERS)}
        for d in sorted(glob.glob(p + '/[0-9]*-*')):
            arm = d.rsplit('-', 1)[1]
            r = json.load(open(d + '/results.json'))['results']
            proof = [x for x in r if x['step'] in ('this app with this server', 'still the same server')]
            assert len(proof) == 2 and all(x['ok'] for x in proof) and proof[0]['notes']['pid'] == proof[1]['notes']['pid'], f'void: {d} has no proof of its pair'
            n, = [x['notes'] for x in r if 'paired flood' in x['step']]
            dead = {b['at'] for b in n['bad'] if b['froze']}
            size = len(n['starts'])
            assert (TRIAL or size == 120) and size == len(n['meters']) == len(n['ms']) + len(dead), f'void: {d}'
            c = collections.Counter(unfinished=len(dead), lasting=sum(bool(b.get('later')) for b in n['bad']))
            lost.setdefault(arm, [0, []]); lost[arm][0] += size; lost[arm][1] += [(m or {}).get('losses', []) for m in n['meters']]
            for i, m in enumerate(n['meters']):
                got = bool(m) and bool(m.get('ready')) and 'seenGap' in m
                missing[arm] += not got
                c['froze'] += i in dead or (m['seenGap'] > 1000 if got else arm != BASE)
                c['blank'] += bool(got and m.get('seenBlank'))
                still[arm].append(m['seenGap'] if got else 25000)
                c['pictures asked'] += (m or {}).get('asked', 0); c['pictures pushed'] += (m or {}).get('pushed', 0)
            for b in n['bad']:
                if b.get('later'):
                    print('  LASTING', os.path.basename(p), os.path.basename(d), json.dumps(b)[:600])
            if KIND == 'drop':
                assert size == len(n['lines']) == len(n['pos']), f'void: {d} has floods without a line check'
                assert n['checks']['repeats']['repeats'] == n['checks']['missing']['missing'] == 1, f'void: {d}'
                for q, w in zip(n['lines'], n['pos']):
                    for k, v in zip(('floods with repeats', 'floods with missing lines', 'floods with changed lines'), (q[1] + w[6] + w[13], q[2] + w[7], q[3])):
                        c[k] += v > 0
                    c['floods with a jump after output that the app threw away'] += w[8] > 0
                    c['floods with odd lines at the end'] += sum(q[1:4]) > 0
                if n.get('outside') or n.get('gapsAtFirst'):
                    c['gaps, also when a picture covered them later'] += len(n['outside'])
                    c['gaps in positions'] += n['gapsAtFirst'] + sum(x[1] for x in n['outside'])
                    print('  OUTSIDE A FLOOD', os.path.basename(p), os.path.basename(d), 'gaps before the self-test', n['gapsAtFirst'], n['outside'])
                for x in n.get('found', []):
                    print('  SELF-TEST', os.path.basename(p), os.path.basename(d), json.dumps(x)[:500])
                    c['floods with repeats'] += x['r']['repeats'] > (x['check'] == 'repeats')
                    c['floods with missing lines'] += x['r']['missing'] > (x['check'] == 'missing')
                    c['floods with changed lines'] += x['r']['changed'] > 0
                for q in n['pos']:
                    for k, v in zip(('pictures', 'blocks across a picture', 'blocks shown already', 'gaps in positions', 'blocks', 'joints read', '', '', 'joints after output that the app threw away', 'times the app threw held output away', 'crossings drawn', 'crossings already in a newer picture', 'crossings that the app threw away', 'joints where the app drew held output over a newer picture'), q):
                        c[k] += v
                for o in n['odd']:
                    print('  ODD', os.path.basename(p), os.path.basename(d), json.dumps(o)[:500])
            floods[arm] += size
            for k, v in c.items():
                total[mode, arm, k] += v
                job[arm][k].append(v / size)
            for k in MEASURES:
                job[arm][k] += [] if k in c else [0]
            job[arm]['ms'].append(st.mean(n['ms'] + [25000] * len(dead)))
        assert all(len(j['ms']) == 2 for j in job.values()), f'void job {p}'
        jobs[mode].append(job)


def holds(by):
    """Rows without a limit: from the last output before a loss to the next picture, the next output, and the first newer number on the screen."""
    for a, (size, v) in by.items():
        hit = sum(bool(x) for x in v)
        flat = [l for x in v for l in x]
        print(f"{a}: losses that reached the app in {hit} of {size} floods, {len(flat)} in all, {sum(l[0] == 'gap' for l in flat)} without a picture")
        for i, name in ((1, 'to the picture'), (2, 'longest hold, to the next output'), (3, 'to newer output on the screen')):
            d = sorted(max(l[i] for l in x if l[i] is not None) for x in v if any(l[i] is not None for l in x))
            if d: print(f"  {name}: median {d[len(d) // 2]} ms, 90th percentile {d[int(len(d) * 0.9)]} ms, 99th {d[int(len(d) * 0.99)]} ms, longest {d[-1]} ms; no end seen {sum(l[i] is None for l in flat)}")


def ends(d):
    """Mean over the jobs and both one-sided 95% ends."""
    m, df = st.mean(d), len(d) - 1
    t = 1.644854 + (1.644854**3 + 1.644854) / (4 * df)
    w = t * st.stdev(d) / math.sqrt(len(d))
    return m, m - w, m + w


for (mode, arm, k), v in sorted(total.items()):
    print(f'{mode:14} {arm:8} {k:11} {v}')
print('floods', dict(floods), 'without a reading', dict(missing))
every = [j for v in jobs.values() for j in v]
if any(missing[a] > 0.005 * floods[a] for a in floods):
    sys.exit('NO VERDICT: too many floods without a reading')
for a in OTHERS:
    good, clear = [], []
    for k, limit in zip(MEASURES, (0.005, 0.005, 0.02) if MIXED else (None, None, 0.005)):
        m, lo, hi = ends([st.mean(j[a][k]) - st.mean(j[BASE][k]) for j in every])
        n = sum(total[s, a, k] for s in SERVERS)
        ok = hi <= limit if limit else n <= 3
        good.append(ok)
        clear.append(lo > 0)
        print(f"{'pass' if ok else 'MISS'}  {a} {k:11} {n} against {sum(total[s, BASE, k] for s in SERVERS)}; difference {m:+.3%} ({lo:+.3%} to {hi:+.3%}), limit {limit if limit else '3 floods'}{'  CLEARLY MORE' if lo > 0 else ''}")
    for s, v in jobs.items():
        m, lo, hi = ends([st.mean(j[a]['ms']) / st.mean(j[BASE]['ms']) - 1 for j in v])
        if not MIXED:
            good.append(hi <= 0.05)
        print(f"{'' if MIXED else 'pass  ' if hi <= 0.05 else 'MISS  '}{a} output time {s}: {m:+.1%} ({lo:+.1%} to {hi:+.1%})")
    if KIND == 'drop':
        gone = sum(total[s, a, 'floods with missing lines'] for s in SERVERS)
        good.append(gone == 0)
        print('pass ' if gone == 0 else 'MISS ', a, 'floods with missing lines', gone)
        for k in ('floods with changed lines', 'floods with a jump after output that the app threw away'):
            here, there = (sum(total[s, x, k] for s in SERVERS) for x in (a, BASE))
            good.append(here == 0)
        if '--five' in sys.argv:
            gaps = sum(total[m, 'new', 'gaps, also when a picture covered them later'] for m in SERVERS)
            print('pass ' if gaps == 0 else 'MISS ', 'new gaps, also when a picture covered them later', gaps)
            good.append(gaps == 0)
            print('pass ' if here == 0 else 'MISS ', a, k, here, 'against', there)
    if MIXED:
        print(a, 'NOT WORSE' if all(good) else 'WORSE' if any(clear) else 'NOT ANSWERED')
    else:
        print('ALL HOLD (look at every lasting one above)' if all(good) else 'MISSED')
if TRIAL and KIND == 'drop':
    # pairs-rule-together.txt, TRIAL: all servers together, since a trial has two jobs for each.
    m, lo, hi = ends([st.mean(j['new']['ms']) / st.mean(j['old']['ms']) - 1 for j in every])
    froze = {a: sum(total[s, a, 'froze'] for s in SERVERS) for a in floods}
    n = floods['new'] + floods['old']
    chance = sum(math.comb(floods['new'], k) * math.comb(floods['old'], froze['new'] + froze['old'] - k) for k in range(froze['new'], froze['new'] + froze['old'] + 1)) / math.comb(n, froze['new'] + froze['old'])
    print(f"TRIAL output time, {len(every)} jobs: {m:+.1%} ({lo:+.1%} to {hi:+.1%}):", 'pass' if hi <= 0.05 else 'MISS')
    print(f"TRIAL freezes: {froze['new']} against {froze['old']}:", 'pass' if froze['new'] <= froze['old'] else f'MORE, chance alone gives as many in {chance:.1%}')
    for a in floods: print(f"TRIAL {a}: in 100 floods {100 * sum(total[s, a, 'pictures asked'] for s in SERVERS) / floods[a]:.1f} pictures asked, {100 * sum(total[s, a, 'pictures pushed'] for s in SERVERS) / floods[a]:.1f} pushed")
for a, v in still.items(): v.sort(); print(f'{a}: longest still moment of a flood, median {v[len(v) // 2]} ms, 90th percentile {v[int(len(v) * 0.9)]} ms, 99th {v[int(len(v) * 0.99)]} ms')
if '--five' in sys.argv:
    pause = {a: v[len(v) // 2] for a, v in still.items()}
    print('pass ' if pause['new'] <= pause['old'] else 'MISS ', 'pause median not above main:', pause)
holds(lost)
