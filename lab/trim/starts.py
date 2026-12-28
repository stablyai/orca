# LAB ONLY. Do identical copies start equally fast? starts.py <file>
import json, statistics as st, sys
d = {}
for x in map(json.loads, open(sys.argv[1])):
    if x.get('op') == 'up': d.setdefault(x['r'], {})[x['v']] = x['start']
for name, rem in (('first', 0), ('later', 1)):
    for a, b in (('same', 'rel'), ('copy', 'rel'), ('copy', 'same')):
        q = [100 * (e[a] / e[b] - 1) for r, e in d.items() if r % 2 == rem and len(e) == 3]
        print(f'{sys.argv[1]} {name} start {a} against {b}: {st.mean(q):+.2f}% +-{2.05 * st.stdev(q) / len(q) ** .5:.2f}')
