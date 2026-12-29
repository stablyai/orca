# LAB ONLY. RULE.md applied.  judge.py <folder of timelines act-clients-n.json> <session.jsonl>... [--shape] [--noise] [--limits f.json]
#   session files are named growth-replay-<act>-<clients>-<arch>-<n>.jsonl; --noise prints limits from main against its copies
import bisect, glob, json, math, os, random, re, statistics as st, sys
SHAPE, NOISE = '--shape' in sys.argv, '--noise' in sys.argv
LIM = json.load(open(sys.argv[sys.argv.index('--limits') + 1])) if '--limits' in sys.argv else {}
A = [a for i, a in enumerate(sys.argv[1:], 1) if not a.startswith('--') and sys.argv[i - 1] != '--limits']
WEIGHT = {'quiet-1': 30, 'quiet-2': 10, 'quiet-5': 5, 'chat-1': 20, 'chat-2': 6, 'chat-5': 3, 'steady-1': 10, 'steady-2': 4, 'steady-5': 2, 'many-1': 10, 'bursts-1': 0}
USE, ANY, WORK = 30e3, 10e3, 30e3
random.seed(20261229)
T975 = {1: 12.706, 2: 4.303, 3: 3.182, 4: 2.776, 5: 2.571, 6: 2.447, 7: 2.365, 8: 2.306, 9: 2.262, 10: 2.228, 12: 2.179, 15: 2.131, 20: 2.086, 25: 2.06, 30: 2.042, 40: 2.021, 60: 2.0, 1000: 1.962}


def t975(df):
    return T975[max(k for k in T975 if k <= max(1, df))]


class Recording:
    def __init__(self, f):
        rows = json.load(open(f))
        self.any = [t for t, k, d in rows]
        self.use = sorted([t for t, k, d in rows if k != 'poll'] + [t + d for t, k, d in rows if k == 'use'])
        spans = sorted((t, t + d) for t, k, d in rows)
        self.starts, self.ends, far = [a for a, _ in spans], [], 0
        for _, b in spans:
            far = max(far, b)
            self.ends.append(far)
        self.last = self.any[-1]

    def hits(self, t, length):
        i = bisect.bisect_right(self.starts, t + length) - 1
        return i >= 0 and self.ends[i] >= t

    def pause(self, t, growth):
        for _ in range(5000):
            i, j = bisect.bisect_right(self.use, t) - 1, bisect.bisect_right(self.any, t) - 1
            need = max(self.use[i] + USE - t if i >= 0 else 0, self.any[j] + ANY - t if growth and j >= 0 else 0)
            if need <= 0 and not self.hits(t, 0):
                return t
            t += max(need, 1000 if need <= 0 else 0)
            if t > self.last:
                return None


def session(f):
    R = [json.loads(l) for l in open(f)]
    act, clients, arch, n = re.search(r'replay-(\w+)-(\d)-(x64|arm64)-(\d+)', os.path.basename(f)).groups()
    out = {}
    for v in sorted({r['v'] for r in R if r['op'] == 'over'}):
        mine = [r for r in R if r.get('v') == v]
        t0 = next(r['t0'] for r in mine if r['op'] == 'over')
        at = [r for r in mine if r['op'] == 'at']
        near = lambda m: min(at, key=lambda r: abs(r['min'] - m))
        out[v] = {
            'trims': [t[2:6] for t in next(r['list'] for r in mine if r['op'] == 'trims') if t[0] == 'server'],
            't0': t0, 'at': at, 'hours': at[-1]['min'] / 60,
            'sent': next(r['list'] for r in mine if r['op'] == 'sent'),
            'keys': [r['ms'] for r in mine if r['op'] == 'key'],
            **{f'mb{m}': near(m)['server']['Private_Dirty'] + near(m)['server']['Private_Clean'] for m in (22, 42, 60)},
            'daemon60': near(60)['daemon']['Private_Dirty'] + near(60)['daemon']['Private_Clean'],
            'cpu': at[-1]['cpu'][0] / 1e3,
        }
    return {'cell': f'{act}-{clients}', 'arch': arch, 'n': int(n), 'arms': out, 'failed': any(r['op'] == 'failed' for r in R)}


S = [session(f) for f in A[1:]]
REC = {c: [Recording(f) for f in sorted(glob.glob(f'{A[0]}/{c}-*.json'))] for c in WEIGHT}
if SHAPE:
    for c in WEIGHT:
        have = [(s['arch'], s['n'], sorted(s['arms']), s['failed']) for s in S if s['cell'] == c]
        print(c, 'recordings', len(REC[c]), 'minutes', [round(r.last / 6e4) for r in REC[c]], 'sessions', have)
    sys.exit()


def cpu_since(a, begin, end):
    """Processor ms between two moments, from readings 15 s apart: lowest and highest it can have been."""
    r = [(x['at'], x['cpu'][0]) for x in a['at']]
    lo = lambda t: max([c for q, c in r if q <= t] or [0])
    hi = lambda t: min([c for q, c in r if q >= t] or [r[-1][1]])
    return max(0, lo(end) - hi(begin)), hi(end) - lo(begin)


def violations(a):
    """Row 2, and for each hand-back whether growth alone asked for it."""
    bad, kinds, before = [], [], a['t0']
    for i, (b, e, _, _) in enumerate(a['trims']):
        low, high = cpu_since(a, before, b)
        by_growth = i > 0 and high < 28e3
        said = [s for s in a['sent'] if s[0] < b - 50]
        use = max([s[0] + (s[2] if s[1] == 'use' else 0) for s in said if s[1] != 'poll'] or [0])
        if b - min(use, b) < USE - 50 or any(s[0] + s[2] > b + 50 for s in said if s[1] != 'key'):
            bad.append((round((b - a['t0']) / 6e4, 2), 'use', round((b - use) / 1e3, 1)))
        if by_growth and b - max([s[0] for s in said] or [0]) < ANY - 50:
            bad.append((round((b - a['t0']) / 6e4, 2), 'message'))
        kinds.append(by_growth)
        before = b
    return bad, kinds


def pct(x, p):
    x = sorted(x)
    return x[min(len(x) - 1, int(len(x) * p))] if x else 0


def values(a):
    ask = [s[2] for s in a['sent'] if s[1] != 'key']
    v = {'mb60': a['mb60'], 'daemon60': a['daemon60'], 'cpu': a['cpu']}
    for name, x in (('key', a['keys']), ('request', ask)):
        for q, p in (('p50', .5), ('p99', .99), ('max', 1)):
            v[f'{name} {q}'] = pct(x, p)
    return v


def spread(d):
    m = st.mean(d)
    return (m, t975(len(d) - 1) * st.stdev(d) / math.sqrt(len(d))) if len(d) > 1 else (m, math.inf)


ROWS = ['key p50', 'key p99', 'key max', 'request p50', 'request p99', 'request max', 'cpu']
if NOISE:
    limits = {}
    for arch in ('x64', 'arm64'):
        for row in ROWS + ['mb60', 'daemon60']:
            d = [values(s['arms'][c])[row] - values(s['arms']['main'])[row] for s in S if s['arch'] == arch for c in s['arms'] if c != 'main']
            sd = math.sqrt(st.mean(x * x for x in d))
            limits[f'{arch} {row}'] = round(t975(len(d)) * sd, 3)
            print(arch, row, 'sd %.3f limit %.3f' % (sd, limits[f'{arch} {row}']), 'differences', len(d))
    json.dump(limits, open('limits.json', 'w'), indent=2)
    sys.exit()

red = []


def row(name, ok, text):
    print('pass' if ok else 'FAIL', name, text)
    if not ok:
        red.append(name)


# 1. overlap rate
DRAWS = 4000
QUIET = [(10 * 6e4, 23 * 6e4), (31 * 6e4, 60 * 6e4)]


def chance(rec, moment, growth, lengths, build):
    """Share of evenly spaced moments at which the hand-back overlaps. main-quiet: any quiet minute instead of its own."""
    hit = 0
    for i in range(DRAWS):
        u = (i + random.random()) / DRAWS
        if build == 'main-quiet':
            u *= sum(b - a for a, b in QUIET)
            t = QUIET[0][0] + u if u < QUIET[0][1] - QUIET[0][0] else QUIET[1][0] + u - (QUIET[0][1] - QUIET[0][0])
        else:
            t = max(0, moment + (2 * u - 1) * 6e4)
        if build == 'fix':
            t = rec.pause(t, growth)
        hit += t is not None and rec.hits(t, random.choice(lengths))
    return hit / DRAWS


def table(build):
    """cell -> [per session: hours, per recording the expected overlaps]"""
    out = {}
    for c in WEIGHT:
        mine = [s['arms'][build.split('-')[0]] for s in S if s['cell'] == c]
        lengths = [t[1] - t[0] for a in mine for t in a['trims']] or [0]
        anywhere = [chance(rec, 0, False, lengths, build) for rec in REC[c]] if build == 'main-quiet' else None
        out[c] = [(a['hours'], [
            len(a['trims']) * anywhere[j] if anywhere else sum(chance(rec, t[0] - a['t0'], k, lengths, build) for t, k in zip(a['trims'], violations(a)[1]))
            for j, rec in enumerate(REC[c])]) for a in mine]
    return out


def rate(tab, c, ses=None, rec=None):
    rows = tab[c]
    ses, rec = ses or range(len(rows)), rec or range(len(REC[c]))
    return sum(st.mean(rows[i][1][j] for j in rec) for i in ses) / sum(rows[i][0] for i in ses)


BUILDS = ('main', 'main-quiet', 'fix')
T = {b: table(b) for b in BUILDS}
total = lambda per: sum(WEIGHT[c] * per[c] for c in WEIGHT) / 100
point = {b: {c: rate(T[b], c) for c in WEIGHT} for b in T}
boot = {b: {c: [] for c in WEIGHT} for b in T}
for _ in range(4000):
    for c in WEIGHT:
        n = len(T['main'][c])
        ses, rec = [random.randrange(n) for _ in range(n)], [random.randrange(3) for _ in range(3)]
        for b in T:
            only_ses, full = rate(T[b], c, ses), rate(T[b], c, ses, rec)
            boot[b][c].append(only_ses + (full - only_ses) * math.sqrt(3 / 2))
ends = lambda x: (pct(x, .025), pct(x, .975))
lo, hi = ends([total({c: boot['fix'][c][i] for c in WEIGHT}) for i in range(4000)])
for m in ('main', 'main-quiet'):
    row(f'1 overlap rate against {m}', hi <= total(point[m]), 'per 100 h: fix %.3f [%.3f, %.3f], main %.3f' % (100 * total(point['fix']), 100 * lo, 100 * hi, 100 * total(point[m])))
    for c in WEIGHT:
        dlo, dhi = ends([f - q for f, q in zip(boot['fix'][c], boot[m][c])])
        each = lambda b: sum(len(s['arms'][b]['trims']) for s in S if s['cell'] == c) / sum(s['arms'][b]['hours'] for s in S if s['cell'] == c)
        row(f'1 {c} against {m}', dlo <= 0, 'fix %.3f main %.3f, difference [%.3f, %.3f] per 100 h; hand-backs an hour fix %.2f main %.2f' % (100 * point['fix'][c], 100 * point[m][c], 100 * dlo, 100 * dhi, each('fix'), each('main')))
# 2. pause rule, 7. loop guard
bad = [(s['cell'], s['arch'], s['n'], *b) for s in S for b in violations(s['arms']['fix'])[0]]
row('2 pause rule', not bad, f'{len(bad)} violations {bad[:5]}')
late = lambda a: sum(t[0] - a['t0'] > 42 * 6e4 for t in a['trims'])
loops = [(s['cell'], s['arch'], s['n']) for s in S if late(s['arms']['fix']) > late(s['arms']['main']) + 1]
row('7 loop guard', not loops, str(loops[:5]))
# 3 to 5
D = lambda c, w, arch, what: [values(s['arms'][w])[what] - values(s['arms']['main'])[what] for s in S if s['arch'] == arch and (c is None or s['cell'] == c)]
for arch in ('x64', 'arm64'):
    for r in ROWS:
        limit = LIM[f'{arch} {r}']
        (m, h), (cm, ch) = spread(D(None, 'fix', arch, r)), spread(D(None, 'same', arch, r))
        row(f'3/5 {arch} {r}', m + h < limit and cm + ch < limit, '%+.3f, at most %+.3f, limit %.3f; copy at most %+.3f' % (m, m + h, limit, cm + ch))
    for r in ('mb60', 'daemon60'):
        for c in WEIGHT:
            limit = max(2, .02 * st.mean(values(s['arms']['main'])[r] for s in S if s['arch'] == arch and s['cell'] == c))
            (m, h), (cm, ch) = spread(D(c, 'fix', arch, r)), spread(D(c, 'same', arch, r))
            row(f'4 {arch} {c} {r}', m + h < limit and cm + ch < limit, '%+.1f MB, at most %+.1f, limit %.1f; copy at most %+.1f' % (m, m + h, limit, cm + ch))
    shown = []
    for minute in (22, 42):
        part = {c: [s['arms']['fix'][f'mb{minute}'] - s['arms']['main'][f'mb{minute}'] for s in S if s['arch'] == arch and s['cell'] == c] for c in WEIGHT}
        m = sum(WEIGHT[c] * st.mean(part[c]) for c in WEIGHT) / 100
        h = t975(min(len(x) for x in part.values()) - 1) * math.sqrt(sum((WEIGHT[c] / 100) ** 2 * st.variance(part[c]) / len(part[c]) for c in WEIGHT))
        shown.append(m + h < 0)
        print('    ', arch, 'minute', minute, '%+.1f MB [%+.1f, %+.1f]' % (m, m - h, m + h))
    row(f'6 {arch} gain', any(shown), '')
met = {b: sum(any(x[0] <= t[1] and x[0] + x[2] >= t[0] for x in s['arms'][b]['sent']) for s in S for t in s['arms'][b]['trims']) for b in ('main', 'fix')}
print('reported: real overlaps', met)
for b in ('main', 'fix'):
    x = [t for s in S for t in s['arms'][b]['trims']]
    print('reported:', b, 'hand-backs', len(x), 'ms p50 %.1f max %.1f, MB returned p50 %.0f' % (pct([t[1] - t[0] for t in x], .5), max(t[1] - t[0] for t in x), pct([t[2] - t[3] for t in x], .5)))
print('RESULT', 'PASSED' if not red else f'NOT PASSED: {len(red)} rows {red}')
