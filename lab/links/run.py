import json, random, statistics as st, subprocess, sys
rounds, out = int(sys.argv[1]), sys.argv[2]
V = ['old', 'b51', 'a51', 'main', 'same', 'fix', 'noL', 'noB']
ROWS = [('0', 'each', '6'), ('0', 'tenth', '60'), ('0', 'id', '6'), ('1', 'each', '6')]
def run(v, r, *extra):
    p = subprocess.run(['node', '--expose-gc', f'out/{v}.cjs', *r, *extra], capture_output=True, text=True, check=True)
    return json.loads(p.stdout.strip().splitlines()[-1])
data = {'/'.join(r[:2]): {v: [] for v in V} for r in ROWS}
mem = {'/'.join(r[:2]): {v: run(v, (r[0], r[1], '1'), 'mem')['mem'] for v in V} for r in ROWS}
for i in range(rounds):
    for r in ROWS:
        order = V[i % 8:] + V[:i % 8]
        if i % 2: order.reverse()
        for v in order: data['/'.join(r[:2])][v].append(run(v, r)['ms'])
    print('round', i, flush=True)
json.dump({'ms': data, 'mem': mem}, open(out, 'w'))
random.seed(1)
def pair(d, a, b):
    x = [p / q for p, q in zip(d[a], d[b])]
    bs = sorted(st.median(random.choices(x, k=len(x))) for _ in range(4000))
    return '%+.1f%% (%+.1f to %+.1f)' % tuple((y - 1) * 100 for y in (st.median(x), bs[100], bs[3899]))
for k, d in data.items():
    print('==', k, {v: round(st.median(x), 1) for v, x in d.items()})
    for a, b in [('same', 'main'), ('main', 'old'), ('fix', 'old'), ('fix', 'main'), ('a51', 'b51'), ('b51', 'old'), ('main', 'a51'), ('noL', 'fix'), ('noB', 'main')]:
        print('  ', a, 'vs', b, pair(d, a, b))
    print('   MB', {v: round(x / 1e6, 2) for v, x in mem[k].items()})
