# LAB ONLY. Noise between two identical builds, to size the run. Never sees the fix.
import json, statistics as st, sys

rows = json.load(open(sys.argv[1]))
assert {x['arm'] for x in rows} == {'base', 'same'}
for runtime in ('node', 'nodeFast', 'bun', 'page'):
    for mode, key, kinds in (('cpu', 'ms', ['seq']), ('mem', 'heap', ['seq', 'logs', 'marks']), ('mem', 'rss', ['seq', 'logs', 'marks'])):
        for kind in kinds:
            at = {(x['r'], x['arm']): x[key] for x in rows if (x['runtime'], x['mode'], x['kind']) == (runtime, mode, kind)}
            d = [round(100 * (at[r, 'same'] / at[r, 'base'] - 1), 2) for r in sorted({r for r, _ in at})]
            print(f"{runtime:9}{mode} {key:5}{kind:6} level {st.median(at.values()):8.1f}  same-base % median {st.median(d):+.2f} sd {st.pstdev(d):.2f}  {d}")
