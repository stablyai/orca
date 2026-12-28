# LAB ONLY. size.py <noise dir>   how often identical builds would miss a time row of part B, from the noise pilot.
import json, math, os, random, statistics as st, sys

LIMIT = 2


def trimmed(x):
    x = sorted(x)
    k = len(x) // 5
    return st.mean(x[k:len(x) - k])


random.seed(1)
rounds = json.load(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'rounds.json')))
total = 0
for platform, R in rounds.items():
    rows = json.load(open(f'{sys.argv[1]}/{platform}/noise.json'))
    clock, jobs, t95 = (1, 8, 1.895) if platform == 'windows-2025' else (0, 4, 2.353)
    for t, n in R.items():
        at = {(x['r'], x['arm']): x['passes'][:20] for x in rows if x['runtime'] == t}
        d = [100 * trimmed([2 * (a[clock] - b[clock]) / (a[clock] + b[clock]) for a, b in zip(at[r, 'same'], at[r, 'base'])]) for r in range(10)]
        miss, N = 0, 3000
        for _ in range(N):
            ok = True
            for who in ('fix', 'control'):
                # Rounds are drawn from the pilot with a random sign; runners differ by a further 0.2%.
                x = [trimmed([random.choice(d) * random.choice((1, -1)) for _ in range(n)]) + random.gauss(0, .2) for _ in range(jobs)]
                h = t95 * st.stdev(x) / math.sqrt(jobs)
                ok &= st.mean(x) + h < LIMIT and (who == 'fix' or st.mean(x) - h > -LIMIT)
            miss += not ok
        total += miss / N
        print(f'{platform:17}{t:9} rounds {n:3}  spread per round {st.stdev(d):5.2f}%  identical builds miss {100 * miss / N:.2f}%')
print(f'all time rows together: at most {100 * total:.1f}%')
