# LAB ONLY. Noise between two identical builds, to size the run. Never sees the fix.
import json, statistics as st, sys


def trimmed(x):
    x = sorted(x)
    k = len(x) // 5
    return st.mean(x[k:len(x) - k])


def round_diff(a, b, which=0):
    """Difference in % between two builds that took turns: mean over the passes without the outer fifths."""
    return 100 * trimmed([2 * (p[which] - q[which]) / (p[which] + q[which] or 1) for p, q in zip(a, b)])


if __name__ == '__main__':
    rows = json.load(open(sys.argv[1]))
    assert {x['arm'] for x in rows} == {'base', 'same'}
    for runtime in ('node', 'nodeFast', 'bun', 'page'):
        at = {(x['r'], x['arm']): x['passes'] for x in rows if x['mode'] == 'cpu' and x['runtime'] == runtime}
        for which, name in ((0, 'processor'), (1, 'wall')):
            d = [round(round_diff(at[r, 'same'], at[r, 'base'], which), 2) for r in sorted({r for r, _ in at})]
            level = st.median(p[which] for x in at.values() for p in x)
            print(f'{runtime:9}{name:10} level {level:7.1f}  same-base % median {st.median(d):+.2f} mean {st.mean(d):+.2f} sd {st.stdev(d):.2f}  {d}')
