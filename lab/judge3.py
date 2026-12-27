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


def typing(dirs):
    """See merge-criterion.txt, A1 and E. The old blocks of a job, in turn, make its two halves for the noise."""
    assert len(dirs) == 3, 'the number of jobs is fixed: 3 a server'
    jobs, sw, unsaved = [], [], dict(old=0, new=0)
    for ds in dirs:
        assert len(ds) == 24, 'void job'
        arms, edits = dict(old=[], new=[]), dict(old=[], new=[])
        for d in ds:
            n, first, more = notes(d, 'typing: '), notes(d, 'switch while the UI'), notes(d, 'more connects')
            assert n['arm'] == d.rsplit('-', 1)[1] == more['arm'], 'arm'
            assert len(n['sessions']) == 4 and n['keysHidden'] == 0 and all(len(k) == 60 and min(k) > 0 for k in n['sessions']), 'void job'
            assert len(more['edits']) == 5, 'void job'
            arms[n['arm']].append(n['sessions'])
            edits[n['arm']].append([dict(first['edit'], real=True), *more['edits']])
            if not more.get('saved'):
                print('  NOT SAVED', d)
                unsaved[n['arm']] += 1
        assert len(arms['old']) == len(arms['new']) == 12
        job = []
        for arm, blocks in (('old', arms['old'][::2]), ('old', arms['old'][1::2]), ('new', arms['new'])):
            ks = [k for b in blocks for k in b]
            job.append(dict(arm=arm, k50=S.mean(map(S.median, ks)), k95=S.mean(q(k, 0.95) for k in ks), slow=S.mean(x >= 13 for k in ks for x in k)))
        print('  halves without, with:', [{k: round(v, 3) for k, v in s.items() if k != 'arm'} for s in job])
        jobs.append(job)
        sw.append(edits)
    for k in ('k50', 'k95'):
        print('  A1', ratio(jobs, k))
    al = {a: [e for j in sw for b in j[a] for e in b] for a in ('old', 'new')}
    for a in al:
        print(f"  switches {a}: {len(al[a])}, lost {sum(e['lost'] for e in al[a])}, not there at the first look {sum(not e['atOnce'] for e in al[a])}, already on disk {sum(e['onDisk'] for e in al[a])}")
    print('  E1 never lost with the PRs:', 'MISS' if unsaved['new'] or any(e['lost'] for e in al['new']) else 'pass')
    for name, key, want in (('E2 real switch, from Connect', 'fromConnect', lambda e: e.get('real')), ('E3 later connects, from Connect', 'fromConnect', lambda e: not e.get('real')), ('E4 all, from the file tab', 'fromTab', lambda e: True)):
        r, z, dr, dz = [], [], [], []
        for j in sw:
            v = lambda bs: q([e[key] for b in bs for e in b if want(e) and not e['lost']], 0.95)
            o, w, h1, h2 = v(j['old']), v(j['new']), v(j['old'][::2]), v(j['old'][1::2])
            r.append(w / o); dr.append(w - o); z.append(abs(h1 - h2) / o); dz.append(abs(h1 - h2))
        r, dr, z, dz = map(S.mean, (r, dr, z, dz))
        word = 'INCONCLUSIVE' if z > 0.1 and dz > 50 else 'pass' if r <= 1.1 or dr <= 50 else 'MISS'
        med = {a: S.median(e[key] for e in al[a] if want(e) and not e['lost']) for a in al}
        print(f'  {name}: p95 {r:.3f}, {dr:+.0f} ms; noise {z * 100:.1f}%, {dz:.0f} ms; medians {med} {word}')


def main(kind, root):
    for mode in MODES:
        parts = sorted(glob.glob(f'{root}/{ {"rule": "paired"}.get(kind, kind)}-{mode}-*'), key=lambda p: int(p.rsplit('-', 1)[1]))
        if not parts:
            continue
        print('\n#', mode, len(parts), 'jobs')
        dirs = [sorted(glob.glob(p + '/[0-9]*-*')) for p in parts]
        if kind == 'typing':
            typing(dirs)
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
