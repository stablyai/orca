"""Judges check (a) by starts-rule.txt: python3 -I starts.py <dir with starts-* jobs> [--trial: any number of jobs]"""
import collections, glob, json, math, os, statistics as st, sys
TRIAL = '--trial' in sys.argv
JOBS, CYCLES, SLOW, LIMIT = 24, 110, 1000, 0.004
parts = sorted(glob.glob(sys.argv[1] + '/starts-*'))
assert TRIAL or len(parts) == JOBS, f'{len(parts)} jobs'
slow = lambda s: not s['ok'] or s['ms'] > SLOW
only = collections.Counter()
starts = {'old': [], 'new': []}
installer = {'old': [], 'new': []}
n = 0
for p in parts:
    cs = [json.loads(l) for l in open(p + '/starts.jsonl')]
    assert TRIAL or len(cs) == CYCLES, f'void job {p}: {len(cs)} cycles'
    here = collections.Counter()
    for c in cs:
        assert sorted(s['build'] for s in c['timed']) == ['new', 'new', 'old', 'old']
        bad = {b: any(slow(s) for s in c['timed'] if s['build'] == b) for b in starts}
        only[bad['new'], bad['old']] += 1
        for b in starts:
            here[b] += bad[b]
            installer[b].append(c['installer'][b])
        for s in c['timed']:
            starts[s['build']].append(s)
            if slow(s):
                print('  SLOW', os.path.basename(p), 'cycle', c['cycle'], 'load', c['load'], json.dumps(s))
    n += len(cs)
    print(f"{os.path.basename(p)}: slow cycles with {here['new']}, without {here['old']}")
q = lambda a, x: sorted(a)[min(len(a) - 1, int(len(a) * x))]
for b, name in (('old', 'without'), ('new', 'with')):
    for what, v in (('timed', starts[b]), ('first after unpacking', [s for s in starts[b] if s['turn'] < 2]), ('second', [s for s in starts[b] if s['turn'] > 1]), ('installer', installer[b])):
        ms = [s['ms'] for s in v]
        print(f"{name:8} {what:22} n={len(ms)} median {st.median(ms):.0f} p95 {q(ms, .95):.0f} p99 {q(ms, .99):.0f} max {max(ms):.0f} over 1 s {sum(map(slow, v))} failed {sum(not s['ok'] for s in v)}")
a, b = only[True, False], only[False, True]
w, o = a + only[True, True], b + only[True, True]
p = sum(math.comb(a + b, i) for i in range(a, a + b + 1)) / 2 ** (a + b)


def loglik(x, y, n, d):
    """Best fit of the paired counts when with minus without is d."""
    best = -math.inf
    for i in range(2001):
        r = i / 2000 * max(0.02, 4 * (x + y + 4) / n)
        u, v = r + max(d, 0), r + max(-d, 0)
        if u + v < 1:
            best = max(best, (x * math.log(u) if x and u else 0 if not x else -math.inf) + (y * math.log(v) if y and v else 0 if not y else -math.inf) + (n - x - y) * math.log(1 - u - v))
    return best


top, d = (a - b) / n, (a - b) / n
peak = loglik(a, b, n, d)
while 2 * (peak - loglik(a, b, n, top)) < 1.644854**2:
    top += 0.00001
print(f'slow cycles: with {w} of {n}, without {o} of {n}; only with {a}, only without {b}; chance {p:.4f}; difference {d:+.3%}, upper end {top:+.3%}, limit {LIMIT:.1%}')
print('PROBLEM' if a > b and p <= 0.05 else ('CLEAR' + ('' if w + o else ', but no slow start in either build: the slow ones of the switches were not reproduced')) if top <= LIMIT else 'NOT ANSWERED')
