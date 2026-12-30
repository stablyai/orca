# LAB ONLY. How much more an unanswered row needs; see DECISION-UNANSWERED.md. Changes no verdict.
#   size.py bench <platform> <judge.py's --todo list> <result.json>...   | server <arch> <rounds> <file.jsonl>...
import json, math, random, statistics as st, sys

T1 = [0, 6.314, 2.92, 2.353, 2.132, 2.015, 1.943, 1.895, 1.86, 1.833, 1.812, 1.796, 1.782, 1.771, 1.761, 1.753]
t1 = lambda df: T1[df] if df < len(T1) else 1.645 + 1.6 / df
random.seed(20261230)
MOST = 200


def trimmed(x):
    x = sorted(x)
    k = len(x) // 5
    return st.mean(x[k:len(x) - k])


def split(jobs, middle):
    """Variance of a job's number: the part of its starts, and the part of the machine."""
    starts = st.mean(st.pvariance([middle(random.choices(x, k=len(x))) for _ in range(300)]) for x in jobs)
    return starts, max(0, st.variance([middle(x) for x in jobs]) - starts)


def fails(n, sd, mean, limit, both, draws=1500):
    bad = 0
    for _ in range(draws):
        m = random.gauss(mean, sd / math.sqrt(n))
        s = sd * math.sqrt(random.gammavariate((n - 1) / 2, 2) / (n - 1))
        bad += (abs(m) if both else m) + t1(n - 1) * s / math.sqrt(n) >= limit
    return bad / draws


def need(jobs, middle, mean, limit, both):
    starts, machine = split(jobs, middle)
    n, r = len(jobs), len(jobs[0])
    if not both and mean >= limit:
        return f'difference {mean:+.2f} is at the limit or above: more measuring does not help'
    sd = math.sqrt(starts + machine)
    machines = next((k for k in range(n, MOST + 1) if fails(k, sd, mean, limit, both) <= .1), None)
    times = next((f for f in [1 + q / 4 for q in range(0, 77)] if fails(n, math.sqrt(starts / f + machine), mean, limit, both) <= .1), None)
    return (f"spread of a job {sd:.2f} (starts {math.sqrt(starts):.2f}, machine {math.sqrt(machine):.2f}); "
            f"machines at {r} starts: {machines or f'over {MOST}'}; starts on {n} machines: {math.ceil(times * r) if times else f'over {20 * r}' if fails(n, math.sqrt(machine) or 1e-9, mean, limit, both) <= .1 else 'not by starts'}")


def bench():
    platform, todo, files = sys.argv[2], json.load(open(sys.argv[3])), sys.argv[4:]
    clock = 1 if 'windows' in platform else 0
    J = [json.load(open(f)) for f in files]
    for t, op, v in todo:
        if v == 'WORSE' or op.startswith('memory'):
            continue
        both, arm = v.startswith('NO ANSWER'), 'same' if v.startswith('NO ANSWER') else 'fix'
        jobs = []
        for j in J:
            c = {(x['r'], x['arm']): x['passes'] for x in j if x['mode'] == 'cpu' and x['runtime'] == t}
            jobs.append([100 * trimmed([2 * (p[op][clock] - q[op][clock]) / (p[op][clock] + q[op][clock]) for p, q in zip(c[r, arm], c[r, 'base'])]) for r in sorted({r for r, _ in c})])
        print(f'{platform} {t} {op} {v}:', need(jobs, trimmed, 0 if both else st.mean(map(trimmed, jobs)), 2, both))


def server():
    arch, rounds, files = sys.argv[2], int(sys.argv[3]), sys.argv[4:]
    J = [{(x['r'], x['op'], x['v']): x for x in map(json.loads, open(f)) if 'r' in x} for f in files]
    for k, name in (('n', 'Node'), ('b', 'Bun')):
        for op in ('idleMemory', 'fullMemory'):
            for part in ('daemon', 'server'):
                f = lambda x: x[part]['Private_Dirty']
                jobs = [[100 * (f(d[r, op, f'{k}-same']) / f(d[r, op, f'{k}-base']) - 1) for r in range(rounds)] for d in J]
                print(f'{arch} {name} {op} {part}:', need(jobs, st.median, 0, 3, True))


{'bench': bench, 'server': server}[sys.argv[1]]()
