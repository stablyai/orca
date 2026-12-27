# LAB ONLY. run.py <rounds> <out.json> | run.py --judge <out.json>...
import json, math, random, statistics as st, subprocess, sys

V = ['before', 'after', 'same', 'noB', 'bW', 'bC', 'bS', 'bF']
KINDS = ['seq', 'logs', 'marks']
if sys.argv[1] != '--judge':
    out = []
    for r in range(int(sys.argv[1])):
        for size in ('300', '1000'):
            for v in random.sample(V, len(V)):
                p = subprocess.run(['taskset', '-c', '1', 'node', f'out/{v}.cjs', 'session', size, '20'], capture_output=True, text=True, check=True)
                ms, delivered = p.stdout.split()
                assert delivered == 'delivered'
                out.append((r, size, v, float(ms)))
    for r in range(3):
        for kind in KINDS:
            for v in random.sample(V, len(V)):
                p = subprocess.run(['node', '--expose-gc', f'out/{v}.mem.cjs', kind], capture_output=True, text=True, check=True)
                rss, heap, count = p.stdout.split()
                assert count == '200'
                out.append((r, 'rss ' + kind, v, float(rss)))
                out.append((r, 'heap ' + kind, v, float(heap)))
    json.dump(out, open(sys.argv[2], 'w'))
    sys.exit()
for arch in ('x64', 'arm64'):
    J = [json.load(open(f)) for f in sys.argv[2:] if arch in f.split('/')[-1]]
    for size in ('300', '1000'):
        D = [{(r, v): ms for r, s, v, ms in j if s == size} for j in J]
        R = range(1 + max(r for r, _ in D[0]))
        print(f'{arch} pieces of {size}, {len(J)} jobs, after = {st.mean(st.median(d[r, "after"] for r in R) for d in D):.1f} ms/MB')
        for a, b in [('same', 'after'), ('after', 'before')] + [(v, 'after') for v in V[3:]]:
            x = [st.median(100 * (d[r, a] / d[r, b] - 1) for r in R) for d in D]
            h = 3.182 * st.stdev(x) / math.sqrt(len(x)) if len(x) == 4 else float('nan')
            print(f'  {a:6} against {b:6} {st.mean(x):+.2f}% [{st.mean(x) - h:+.2f}, {st.mean(x) + h:+.2f}]  per job', [round(q, 1) for q in x])
    for kind in KINDS:
        row = []
        for v in V:
            h, m = (st.median(ms for j in J for r, s, w, ms in j if w == v and s == f'{k} {kind}') for k in ('heap', 'rss'))
            row.append((v, h, m))
        base = dict((v, h) for v, h, _ in row)['after']
        print(f'  {arch} memory {kind}: ' + ', '.join(f'{v} {h:.0f} MB ({100 * (h / base - 1):+.1f}%, resident {m:.0f})' for v, h, m in row))
