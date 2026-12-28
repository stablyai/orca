# LAB ONLY. read.py <family-arch>=<files,...> ... : differences against rel and between neighbours, see METHOD.md
import json, statistics as st, sys
T = {1: 12.71, 2: 4.303, 3: 3.182, 4: 2.776, 5: 2.571, 6: 2.447, 7: 2.365}
ORDER = 'relpub rel same p281 p716f p1147f main m1745 pre z now'.split()
ROWS = [('first start', 'up', 0, lambda x: x['start'], 1), ('later start', 'up', 1, lambda x: x['start'], 1),
        ('first start cpu', 'up', 0, lambda x: x['startCpu'], 1), ('later start cpu', 'up', 1, lambda x: x['startCpu'], 1),
        ('MB 8 s after first', 'idle', 0, lambda x: x['server']['Private_Dirty'], 0), ('MB 8 s after later', 'idle', 1, lambda x: x['server']['Private_Dirty'], 0),
        ('MB after 5 quiet min', 'rested', None, lambda x: x['server']['Private_Dirty'], 0),
        ('daemon MB 8 s after later', 'idle', 1, lambda x: x['daemon']['Private_Dirty'], 0)]
def interval(v):
    m = st.mean(v)
    return m, (T.get(len(v) - 1, 2.0) * st.stdev(v) / len(v) ** .5 if len(v) > 1 else float('nan'))
def table(files, op, rem, get):
    jobs = []
    for f in files:
        d = {}
        for x in map(json.loads, open(f, encoding='utf-8')):
            if x.get('op') == op and (rem is None or x['r'] % 2 == rem): d.setdefault(x['r'], {})[x['v']] = get(x)
        jobs.append(d)
    return jobs
for group in sys.argv[1:]:
    name, files = group.split('='); files = files.split(',')
    for title, op, rem, get, percent in ROWS:
        jobs = table(files, op, rem, get)
        arms = [a for a in ORDER if all(a in e for d in jobs for e in d.values())] if any(jobs) else []
        if not arms: continue
        extra = {a for d in jobs for e in d.values() for a in e} - set(ORDER)
        if extra: sys.exit(f'unknown arms {extra}')
        base = st.median(e['rel'] for d in jobs for e in d.values())
        print(f'\n{name} {title}: rel {base:.0f}, {len(jobs)} jobs, {sum(map(len, jobs))} rounds')
        def diff(a, b):
            q = [[(100 * (e[a] / e[b] - 1) if percent else e[a] - e[b]) for e in d.values()] for d in jobs if d]
            m, h = interval([st.median(v) for v in q]); pm, ph = interval([z for v in q for z in v])
            return f'{m:+6.2f} ±{h:5.2f} (pooled {pm:+6.2f} ±{ph:4.2f})'
        prev = 'rel'
        for a in arms:
            if a == 'rel': continue
            step = a not in ('relpub', 'same')
            print(f'  {a:7} {diff(a, "rel")}' + (f'   step {diff(a, prev)}' if step else ''))
            if step: prev = a
