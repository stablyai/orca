"""LAB ONLY. sum.py <file...>: medians in ms with a bootstrap 95% range of the gap to NN."""
import json, random, statistics as st, sys, collections
D = collections.defaultdict(lambda: collections.defaultdict(list)); why = collections.Counter()
for f in sys.argv[1:]:
    for l in open(f):
        r = json.loads(l)
        if r['ev'] != 'detect': print(json.dumps(r)[:700]); continue
        why[r['arm'], r['why']] += 1
        k = 'fixed' if r['fixed'] else 'random'; d = D[k, r['arm']]
        d['old measure: shown to answer'].append(r['answered'] - r['shown'])
        d['typed to shown'].append(r['shown'] - r['typed'])
        d['typed to answer'].append(r['answered'] - r['typed'])
        # The server looks every 2 s after the wait arrives; what is left is its own work plus the way there and back.
        d['answer after the 2 s look'].append((r['answered'] + 1000) % 2000 - 1000)
        d['wait to answer'].append(r['answered'])
random.seed(1); print(dict(why))
for k in ('fixed', 'random'):
    for m in ('old measure: shown to answer', 'typed to shown', 'typed to answer', 'wait to answer', 'answer after the 2 s look'):
        a = D[k, 'NN'][m]; print('==', k, m)
        for arm in ('NN', 'NB', 'BN', 'BB'):
            b = D[k, arm][m]
            if not b or not a: continue
            g = sorted(st.median(random.choices(b, k=len(b))) - st.median(random.choices(a, k=len(a))) for _ in range(2000))
            s = sorted(b); print(f"  {arm} n {len(b)} p50 {st.median(b):.1f} p95 {s[int(len(s)*.95)]:.1f}  gap {st.median(b)-st.median(a):+.1f} [{g[50]:+.1f}, {g[1949]:+.1f}]")
