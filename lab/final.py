"""Judges the measurement of final-rule.txt: python3 -I final.py <dir with paired-*, typing-* and switch-* jobs> [--trial]
--trial skips the job counts, for tests on earlier runs. Any missing or incomplete session stops it: a void job is never judged."""
import glob, json, math, os, statistics as st, sys
TRIAL = '--trial' in sys.argv
SERVERS = ('node-ab', 'bun-ab', 'bun-daemon-ab')
q = lambda a, p: sorted(a)[min(len(a) - 1, int(len(a) * p))]
results = []


def point(n, text, ok):
    results.append(ok)
    print(f"  {'pass' if ok else 'MISS'}  {n:>3}  {text}")


def note(d, word):
    r = [x for x in json.load(open(d + '/results.json'))['results'] if word in x['step']]
    assert len(r) == 1 and r[0]['notes'], f'void: {d} has no "{word}"'
    return r[0]['notes']


def share_top(c, n):
    """Upper end of the one-sided 95% interval of a share."""
    cdf = lambda p: sum(math.exp(math.lgamma(n + 1) - math.lgamma(k + 1) - math.lgamma(n - k + 1) + k * math.log(p) + (n - k) * math.log1p(-p)) for k in range(c + 1))
    lo, hi = c / n, 1 - 1e-12
    for _ in range(60):
        m = (lo + hi) / 2
        lo, hi = (m, hi) if cdf(m) > 0.05 else (lo, m)
    return hi


def share_low(c, n):
    """Lower end of the same interval."""
    return 1 - share_top(n - c, n) if c else 0.0


# The most setbacks of one flood in the pilot.
WORST_SETBACKS = 4


def has_reading(x):
    return bool(x) and bool(x.get('ready')) and all(k in x for k in ('setbacks', 'seenGap', 'seenBlank'))


def tail(c, n):
    return sum(math.comb(n, i) for i in range(c + 1)) / 2**n if n else 1.0


def fisher(a, b, na, nb):
    """Chance of at least a with the PRs, given a + b in all, if the PRs change nothing."""
    k = a + b
    return sum(math.comb(na, i) * math.comb(nb, k - i) for i in range(a, min(k, na) + 1)) / math.comb(na + nb, k)


def top(jobs):
    """jobs: (with, without). Mean over the jobs of with minus without, and the upper end of its one-sided 95% interval."""
    d = [st.mean(w) - st.mean(o) for w, o in jobs]
    df = sum(len(g) - 1 for j in jobs for g in j)
    var = sum((x - st.mean(g)) ** 2 for j in jobs for g in j for x in g) / df
    z = 1.644854
    t = z + (z**3 + z) / (4 * df) + (5 * z**5 + 16 * z**3 + 3 * z) / (96 * df * df)
    return st.mean(d), st.mean(d) + t * math.sqrt(var * sum(1 / len(w) + 1 / len(o) for w, o in jobs)) / len(jobs)


def sessions(kind, mode, jobs, per):
    parts = sorted(glob.glob(f'{sys.argv[1]}/{kind}-{mode}-*'))
    assert TRIAL or len(parts) == jobs, f'{kind} {mode}: {len(parts)} jobs, not {jobs}'
    out = []
    for p in parts:
        ds = sorted(glob.glob(p + '/[0-9]*-*'))
        arms = {a: [d for d in ds if d.endswith('-' + a)] for a in ('new', 'old')}
        assert len(ds) == per and len(arms['new']) == len(arms['old']) == per // 2, f'void job {p}: {len(ds)} sessions'
        out.append(arms)
    return out


def main():
    total = {a: dict(floods=0, lasting=0, temporary=0, blank=0, froze=0, unfinished=0, missing=0) for a in ('new', 'old')}
    slow = {a: [] for a in ('new', 'old')}
    count = {a: 0 for a in ('new', 'old')}
    lost = {a: 0 for a in ('new', 'old')}
    for mode in SERVERS:
        print('\n#', mode)
        jobs = sessions('paired', mode, 24, 4)
        here = {a: dict.fromkeys(total['new'], 0) for a in total}
        back, ms = [], []
        for j in jobs:
            b, m = {}, {}
            for a, ds in j.items():
                b[a], m[a] = [], []
                for d in ds:
                    n = note(d, 'paired flood')
                    M = n['meters']
                    assert len(M) == 120, f'void: {d}'
                    ends = {b['at'] for b in n['bad'] if b['froze']}
                    assert len(n['ms']) + len(ends) == 120, f'void: {d} has a flood with neither an end nor a verdict'
                    h = here[a]
                    h['floods'] += 120
                    h['lasting'] += sum(bool(x['later']) for x in n['bad'])
                    h['temporary'] += sum(not x['later'] for x in n['bad'])
                    # A missing reading counts as the worst for the build with the PRs and as the best for the one without.
                    worst, gone = a == 'new', [not has_reading(x) for x in M]
                    h['missing'] += sum(gone)
                    h['unfinished'] += len(ends)
                    h['blank'] += sum(worst if g and not (x and 'seenBlank' in x) else x['seenBlank'] > 0 for g, x in zip(gone, M))
                    h['froze'] += sum(i in ends or (worst if g and not (x and 'seenGap' in x) else x['seenGap'] > 1000) for i, (g, x) in enumerate(zip(gone, M)))
                    b[a].append(sum((WORST_SETBACKS if worst else 0) if g else sum(s[0] >= 100 for s in x['setbacks']) for g, x in zip(gone, M)) / 120)
                    m[a].append(math.log(st.median(n['ms'] + [25000] * len(ends))))
                    for x in n['bad']:
                        print('     WRONG SCREEN', a, os.path.basename(d), json.dumps(x)[:300])
            back.append((b['new'], b['old']))
            ms.append((m['new'], m['old']))
        print('  with', here['new'], '\n  without', here['old'])
        for a in here:
            assert here[a]['missing'] <= 0.005 * here[a]['floods'], f"NO VERDICT: {here[a]['missing']} of {here[a]['floods']} floods without a reading, {mode} {a}"
        for k in ('unfinished', 'lasting', 'temporary', 'froze'):
            print(f'        REPORT {k:10}', '; '.join(f"{t} the PRs {h[k]} of {h['floods']} = {h[k] / h['floods']:.2%} ({share_low(h[k], h['floods']):.2%} to {share_top(h[k], h['floods']):.2%})" for t, h in (('without', here['old']), ('with', here['new']))))
        for a in total:
            for k in total[a]:
                total[a][k] += here[a][k]
        w, o = here['new'], here['old']
        point('1', f"no more lasting wrong screens than without the PRs: {w['lasting']} and {o['lasting']}", w['lasting'] <= o['lasting'])
        p = tail(o['froze'], w['froze'] + o['froze'])
        point('2', f"freezes not clearly more than without: {w['froze']} and {o['froze']}", not (w['froze'] > o['froze'] and p <= 0.025))
        p = tail(o['unfinished'], w['unfinished'] + o['unfinished'])
        point('11', f"floods that never finished on screen not clearly more than without: {w['unfinished']} and {o['unfinished']}", not (w['unfinished'] > o['unfinished'] and p <= 0.025))
        d, u = top(back)
        point('5', f'setbacks of 100 ms or more in a flood: {d:+.3f}, upper end {u:+.3f}, limit +0.1', u <= 0.1)
        d, u = top(ms)
        point('7', f'output time x{math.exp(d):.3f}, upper end x{math.exp(u):.3f}, limit x1.10', u <= math.log(1.10))
        print(f'        REPORT output time {100 * math.expm1(d):+.1f}%, 90% interval {100 * math.expm1(2 * d - u):+.1f}% to {100 * math.expm1(u):+.1f}%')
        blocks = []
        for j in sessions('typing', mode, 2, 24):
            b = {}
            for a, ds in j.items():
                b[a] = []
                for d in ds:
                    n, more = note(d, 'typing: '), note(d, 'more connects')
                    first = note(d, 'switch while the UI')['edit']
                    assert len(n['sessions']) == 4 and n['keysHidden'] == 0 and all(len(k) == 60 and min(k) > 0 for k in n['sessions']) and len(more['edits']) == 5, f'void: {d}'
                    es = [first, *more['edits']]
                    lost[a] += sum(e['lost'] for e in es) + (not more.get('saved'))
                    count[a] += 6
                    seen = [e for e in es[1:] if not e['lost']]
                    b[a].append(dict(k50=st.mean(map(st.median, n['sessions'])), k95=st.mean(q(k, 0.95) for k in n['sessions']), later=st.median(e['fromConnect'] for e in seen), tab=st.median(e['fromTab'] for e in seen), first=first['fromConnect'] if not first['lost'] else None))
            blocks.append(b)
        for n, key, what, lim in (('6', 'k50', 'typing, median', 8), ('6', 'k95', 'typing, 95th percentile', 17), ('9', 'later', 'later connects until the edit shows', 100), ('9', 'tab', 'click on the tab until the edit shows', 50)):
            d, u = top([([x[key] for x in b['new']], [x[key] for x in b['old']]) for b in blocks])
            point(n, f'{what}: {d:+.1f} ms, 90% interval {2 * d - u:+.1f} to {u:+.1f}, limit +{lim}', u <= lim)
        if mode == 'node-ab':
            continue
        real = [{a: [(x['first'], '') for x in b[a]] for a in b} for b in blocks]
        for j in sessions('switch', mode, 12, 52):
            r = {a: [] for a in j}
            for a, ds in j.items():
                for d in ds:
                    e = note(d, 'switch while the UI')['edit']
                    lost[a] += e['lost']
                    count[a] += 1
                    r[a].append((None if e['lost'] else e['fromConnect'], d))
            real.append(r)
        times = []
        for r in real:
            v = {a: [x for x, _ in r[a] if x is not None] for a in r}
            mid = st.median(v['old'])
            times.append((v['new'], v['old']))
            for a in r:
                slow[a] += [(round(x - mid), d[-40:]) for x, d in r[a] if x is not None and x > mid + 3000]
                total[a]['switches'] = total[a].get('switches', 0) + len(r[a])
        d, u = top(times)
        point('9', f'real switch until the edit shows: {d:+.0f} ms, upper end {u:+.0f}, limit +500', u <= 500)
    print('\n# all servers')
    w, o = total['new'], total['old']
    print('  with', w, '\n  without', o)
    for n, k, lim in (('1', 'lasting', 0.005), ('3', 'temporary', 0.01), ('4', 'blank', 0.01), ('11', 'unfinished', 0.0015)):
        u = share_top(w[k], w['floods'])
        point(n, f"{k}: {w[k]} of {w['floods']}, upper end {u:.2%}, limit {lim:.2%}; without {o[k]}", u <= lim)
    p = tail(w['froze'], w['froze'] + o['froze'])
    point('2', f"freezes over 1 s: {w['froze']} with, {o['froze']} without, chance {p:.4f}, limit 0.05", p <= 0.05)
    point('8', f"edits lost: {lost['new']} of {count['new']} with, {lost['old']} of {count['old']} without", lost['new'] == 0)
    for a in slow:
        for x in slow[a]:
            print('     SLOW SWITCH', a, x)
    a, b = len(slow['new']), len(slow['old'])
    p = fisher(a, b, w['switches'], o['switches'])
    point('10', f"slow switches: {a} of {w['switches']} with, {b} of {o['switches']} without, chance {p:.3f}, limit 0.025", p > 0.025)
    print(f"\n{'ALL POINTS PASS' if all(results) else 'RULE MISSED'}: {sum(results)} of {len(results)}")


main()
