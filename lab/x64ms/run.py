# LAB ONLY. run.py <rounds> <out.json> | run.py --judge <out.json>...
import json, math, random, statistics as st, subprocess, sys

V = ['old', 'before', 'after', 'same', 'noP', 'noI', 'noB', 'noD']
if sys.argv[1] != '--judge':
    out = []
    for r in range(int(sys.argv[1])):
        for size in ('300', '1000'):
            for v in random.sample(V, len(V)):
                p = subprocess.run(['taskset', '-c', '1', 'node', f'out/{v}.cjs', 'session', size, '20'], capture_output=True, text=True, check=True)
                ms, delivered = p.stdout.split()
                assert delivered == 'delivered'
                out.append((r, size, v, float(ms)))
    json.dump(out, open(sys.argv[2], 'w'))
    sys.exit()
for arch in ('x64', 'arm64'):
    J = [json.load(open(f)) for f in sys.argv[2:] if arch in f.split('/')[-1]]
    for size in ('300', '1000'):
        D = [{(r, v): ms for r, s, v, ms in j if s == size} for j in J]
        R = range(1 + max(r for r, _ in D[0]))
        print(f'{arch} pieces of {size}, {len(J)} jobs, after = {st.mean(st.median(d[r, "after"] for r in R) for d in D):.1f} ms/MB')
        for a, b in [('same', 'after'), ('before', 'old'), ('after', 'before'), ('after', 'old')] + [(v, 'after') for v in V[4:]]:
            x = [st.median(100 * (d[r, a] / d[r, b] - 1) for r in R) for d in D]
            h = 3.182 * st.stdev(x) / math.sqrt(len(x)) if len(x) == 4 else float('nan')
            print(f'  {a:6} against {b:6} {st.mean(x):+.2f}% [{st.mean(x) - h:+.2f}, {st.mean(x) + h:+.2f}]  per job', [round(q, 1) for q in x])
