"""Judges the third run: python3 judge3.py rule|typing|jumps <dir>. See paired-rule-3.txt and merge-criterion.txt."""
import glob, json, math, random, statistics as S, sys
MODES = ('node-ab', 'bun-ab', 'bun-daemon-ab')
q = lambda a, p: sorted(a)[min(len(a) - 1, int(len(a) * p))]


def notes(d, word):
    r = [x for x in json.load(open(d + '/results.json'))['results'] if word in x['step']]
    assert len(r) == 1, d
    return r[0]['notes']


def session(d):
    n = notes(d, 'paired flood')
    m = n['meters']
    back = [x.get('seenBack', x['back']) for x in m]
    return dict(
        d=d, arm=n['arm'], reps=len(n['ms']) + n.get('freezes', 0),
        lasting=sum(bool(b['later']) for b in n['bad']), temporary=sum(not b['later'] for b in n['bad']),
        blank=sum(x.get('seenBlank', x['blank']) for x in m), jumps=sum(back),
        old_blank=sum(x['blank'] for x in m), old_jumps=sum(x['back'] for x in m),
        still=sum(x.get('seenGap', x['gap']) > 1000 for x in m), old_still=sum(x['gap'] > 1000 for x in m),
        k50=S.median(n['keys']), k95=q(n['keys'], 0.95), ms=S.median(n['ms']), cpu=n['serverCpuMs'],
        other=n.get('otherLayer'), covered=n.get('coveredLooks'), hiddenKeys=n.get('keysHidden'), bad=n['bad'])


def ratio(jobs, key):
    r, z = [], []
    for j in jobs:
        o = [s[key] for s in j if s['arm'] == 'old']
        r.append(S.mean([s[key] for s in j if s['arm'] == 'new']) / S.mean(o))
        z.append(abs(o[0] - o[1]) / S.mean(o))
    r, z = S.mean(r), S.mean(z)
    word = 'INCONCLUSIVE' if z > 0.1 else 'pass' if r <= 1.1 else 'MISS'
    return f'{key}: {r:.3f} noise {z * 100:.1f}% {word}'


def t975(df):
    z = 1.959964
    return z + (z**3 + z) / (4 * df) + (5 * z**5 + 16 * z**3 + 3 * z) / (96 * df * df)


def interval(jobs):
    """jobs: (logs with, logs without) per job."""
    d = [S.mean(w) - S.mean(o) for w, o in jobs]
    m = S.mean(d)
    c = 1 / len(jobs[0][0]) + 1 / len(jobs[0][1])
    ss = sum((x - S.mean(g)) ** 2 for j in jobs for g in j for x in g) + sum((x - m) ** 2 for x in d) / c
    df = sum(len(g) - 1 for j in jobs for g in j) + len(jobs) - 1
    h = t975(df) * math.sqrt(ss / df * c / len(jobs))
    return math.exp(m - h), math.exp(m), math.exp(m + h), df


def main(kind, root):
    for mode in MODES:
        parts = sorted(glob.glob(f'{root}/{ {"rule": "paired"}.get(kind, kind)}-{mode}-*'), key=lambda p: int(p.rsplit('-', 1)[1]))
        if not parts:
            continue
        print('\n#', mode, len(parts), 'jobs')
        dirs = [sorted(glob.glob(p + '/[1-6]-*')) for p in parts]
        if kind == 'typing':
            jobs = []
            for ds in dirs:
                assert len(ds) == 4
                job = []
                for d in ds:
                    n = notes(d, 'typing: ')
                    assert len(n['sessions']) == 24 and n['keysHidden'] == 0
                    job.append(dict(arm=n['arm'], k50=S.mean(S.median(k) for k in n['sessions'])))
                print(' blocks', [(s['arm'], round(s['k50'], 2)) for s in job])
                jobs.append(job)
            print(' ', ratio(jobs, 'k50'))
            continue
        jobs = [[session(d) for d in ds] for ds in dirs]
        want = 6 if kind == 'jumps' else 4
        for j in jobs:
            assert len(j) == want and all(s['reps'] == 120 for s in j), 'void job'
            for s in j:
                print('  ', {k: round(v, 1) if isinstance(v, float) else v for k, v in s.items() if k not in ('bad', 'd')}, s['d'][-7:])
                for b in s['bad']:
                    print('     BAD', json.dumps(b)[:400])
        if kind == 'rule':
            tot = {a: {k: sum(s[k] for j in jobs for s in j if s['arm'] == a) for k in ('reps', 'lasting', 'temporary', 'blank', 'jumps', 'old_blank', 'old_jumps', 'still', 'old_still')} for a in ('old', 'new')}
            o, w = tot['old'], tot['new']
            print('  without', o, '\n  with   ', w)
            print('  1 lasting', 'pass' if w['lasting'] == 0 else 'MISS', '(2: read every BAD line for missing text)')
            for k, name in (('temporary', '3a'), ('blank', '3b'), ('jumps', '3c')):
                print(' ', name, k, o[k], '->', w[k], 'pass' if w[k] <= o[k] else 'MISS')
            for k in ('k50', 'k95', 'ms', 'cpu'):
                print('  4', ratio(jobs, k))
        else:
            assert all(s['arm'] == ('new' if s['d'].endswith('-new') else 'old') for j in jobs for s in j)
            log = lambda j, *ends: [math.log(s['jumps']) for s in j if s['d'].rsplit('-', 1)[1] in ends]
            lo, m, hi, df = interval([(log(j, 'new'), log(j, 'olda', 'oldb')) for j in jobs])
            print(f'  B with/without {m:.4f}, 95% {lo:.4f} to {hi:.4f}, df {df}:', 'pass' if hi <= 1.05 else 'MISS')
            lo, m, hi, df = interval([(log(j, 'oldb'), log(j, 'olda')) for j in jobs])
            print(f'  A/A {m:.4f}, 95% {lo:.4f} to {hi:.4f}, df {df}:', 'pass' if hi <= 1.05 else 'would miss (false alarm)')
            rnd, miss = random.Random(1), 0
            for _ in range(2000):
                split = []
                for j in jobs:
                    x = log(j, 'olda', 'oldb')
                    rnd.shuffle(x)
                    split.append((x[:2], x[2:]))
                miss += interval(split)[2] > 1.05
            print(f'  false alarms {miss / 20:.1f}% of 2000 random A/A splits')
            print('  C lasting wrong with the PRs:', sum(s['lasting'] for j in jobs for s in j if s['arm'] == 'new'))


main(*sys.argv[1:])
