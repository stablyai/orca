# LAB ONLY. memory-pilot.py <result.jsonl>...   unchanged main against itself, every copy with its own files. Never sees the fix.
import json, statistics as st, sys

FIELDS = [('total', 'Pss')] + [(p, f) for p in ('daemon', 'server') for f in ('Pss', 'Private_Dirty', 'Private_Clean', 'Shared_Clean')]


def value(x, part, field):
    return x['daemon'][field] + x['server'][field] if part == 'total' else x[part][field]


for path in sys.argv[1:]:
    rows = [json.loads(l) for l in open(path)]
    assert not [x for x in rows if 'err' in x] and not [x for x in rows if x['op'] == 'up' and 'fix' in x['v']]
    R = sorted({x['r'] for x in rows if x['op'] == 'memory'})
    print(path.split('/')[-1], len(R), 'rounds, seconds', [round(x['ms'] / 1000) for x in rows if x['op'] == 'roundDone'])
    for k in 'nb':
        for after in (4, 12, 20):
            at = {(x['r'], x['v'][2:]): x for x in rows if x['op'] == 'memory' and x['v'][0] == k and x['after'] == after}
            for part, field in FIELDS if after == 20 else FIELDS[:1]:
                level = [value(x, part, field) for x in at.values()]
                out = []
                for a, b in (('same', 'base'), ('third', 'base'), ('third', 'same')):
                    d = [100 * (value(at[r, a], part, field) - value(at[r, b], part, field)) / st.mean(level) for r in R]
                    out.append(f'{a}-{b} mean {st.mean(d):+6.2f}% median {st.median(d):+6.2f}% sd {st.stdev(d):5.2f}')
                print(f'  {k} after {after:2} s {part:6} {field:13} {st.mean(level):6.1f} MB ({min(level):.0f}-{max(level):.0f})  ' + '  |  '.join(out))
