# LAB ONLY. whole-pass.py <platform> <result.json>...   information only, added after the run started: all rows of a pass summed. Changes no verdict.
import json, statistics as st, sys

T2 = {7: 2.365}


def trimmed(x):
    x = sorted(x)
    k = len(x) // 5
    return st.mean(x[k:len(x) - k])


platform, clock = sys.argv[1], 1 if 'windows' in sys.argv[1] else 0
J = [json.load(open(f)) for f in sys.argv[2:]]
print('Information only, added after the run started. Sum of all rows per pass,', 'elapsed time' if clock else 'processor time')
for t in ('page', 'bun', 'node', 'nodeFast'):
    D, level = {}, []
    for j in J:
        c = {(x['r'], x['arm']): [sum(v[clock] for v in p.values()) for p in x['passes']] for x in j if x['mode'] == 'cpu' and x['runtime'] == t}
        R = sorted({r for r, _ in c})
        level += [st.median(c[r, 'base']) for r in R]
        for a in {a for _, a in c} - {'base'}:
            D.setdefault(a, []).append(trimmed([100 * trimmed([2 * (p - q) / (p + q) for p, q in zip(c[r, a], c[r, 'base'])]) for r in R]))
    for a, x in sorted(D.items()):
        h = T2[len(x) - 1] * st.stdev(x) / len(x) ** .5
        print(f'{platform} {t} whole pass ({st.median(level):.0f} ms) {a:5} {st.mean(x):+.2f}% [{st.mean(x) - h:+.2f}, {st.mean(x) + h:+.2f}]')
