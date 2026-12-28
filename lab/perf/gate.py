# LAB ONLY. python3 -I gate.py <apple|intel> <file.jsonl>...   applies RULE.md, once, when every job has ended
import json, math, random, statistics as st, sys
chip = sys.argv[1]; assert chip == 'apple', 'RULE.md judges Apple only'; rows = [json.loads(l) for f in sys.argv[2:] for l in open(f)]; random.seed(7)
ARMS = ['old', 'mainA', 'mainB', 'bun']; MAIN = ['mainA', 'mainB']
PLANNED = {'apple': {'type': 504, 'work': 300, 'chat1': 84, 'chat5': 264}, 'intel': {'type': 1302, 'work': 304, 'chat1': 96, 'chat5': 272}}[chip]
UNDECIDED = {'apple': {'dialog shown'}, 'intel': {'dialog shown', 'ctrl+c p95', 'typing quiet p95'}}[chip]
# name, operation, field, statistic within a round, kind of round, memory (1: decides, 2: reported beside the verdict)
ROWS = [('typing flood p50', 'typingFlood', 'a', 'mid', 'type', 0), ('typing flood p95', 'typingFlood', 'a', 'p95', 'type', 0),
        ('typing quiet p50', 'typingQuiet', 'a', 'mid', 'type', 0), ('typing quiet p95', 'typingQuiet', 'a', 'p95', 'type', 0),
        ('ctrl+c p50', 'ctrlC', 'a', 'mid', 'type', 0), ('ctrl+c p95', 'ctrlC', 'a', 'p95', 'type', 0),
        ('flood server cpu', 'typingFlood', 'cpu', 'mid', 'type', 0), ('first start', 'startFirst', 'a', 'mid', 'type', 0), ('start again', 'startAgain', 'a', 'mid', 'type', 0),
        ('output 10 MB', 'output10', 'a', 'mid', 'work', 0), ('colour output', 'colour', 'a', 'mid', 'work', 0), ('agent output', 'agent', 'a', 'mid', 'work', 0),
        ('output server cpu', 'output10', 'cpu', 'mid', 'work', 0), ('agent server cpu', 'agent', 'cpu', 'mid', 'work', 0),
        *[(f'{o} {n}', o, f, 'mid', 'work', 1) for o in ('idle', 'after') for n, f in (('footprint', 'a'), ('resident', 'rss'), ('tree footprint', 'tree'), ('tree resident', 'treeRss'))],
        ('peak footprint', 'after', 'peak', 'mid', 'work', 1),
        *[(f'{c} chats {n}', f'chat{c}', f, 'mid', f'chat{c}', m) for c in (1, 5) for n, f, m in (('footprint', 'a', 1), ('resident', 'rss', 2), ('tree footprint', 'tree', 1), ('tree resident', 'treeRss', 2))], ('dialog shown', 'detect', 'shown', 'mid', 'work', 0)]
D, errs, why = {}, {}, {}
for r in rows:
    if 'err' in r: errs.setdefault(r['v'], []).append((r['job'], r['r'], r['op'], r['err'][:110])); continue
    for f in ('a', 'cpu', 'rss', 'tree', 'treeRss', 'peak', 'shown'):
        if f in r: D.setdefault((r['op'], f), {}).setdefault((r['job'], r['r']), {}).setdefault(r['v'], []).append(r[f] if isinstance(r[f], list) else [r[f]])
    for i, w in enumerate(r.get('why', [])): why.setdefault(r['v'], set()).add((i % 2, w))
def p95(a): a = sorted(a); return a[min(len(a) - 1, int(len(a) * .95))]
def level(passes, how): return p95([x for p in passes for x in p]) if how == 'p95' else st.mean(st.median(p) for p in passes)
def middle(d): d = sorted(d); k = int(len(d) * .2); return st.mean(d[k:len(d) - k])
STRICT = st.NormalDist().inv_cdf(1 - .05 / (2 * len(ROWS)))  # 5% for all comparisons of one chip together
def compare(jobs, x, y):  # percent by which x is above y
    ds = [[100 * (st.mean(math.log(r[a]) for a in x) - st.mean(math.log(r[a]) for a in y)) for r in g] for g in jobs]
    b = sorted(middle([v for g in ds for v in random.choices(g, k=len(g))]) for _ in range(2000))
    m = middle([v for g in ds for v in g]); return m, b[50], b[1949], m - STRICT * st.stdev(b)
control = True; bad, unsure, suspect, main_slower, short, beside = [], [], [], [], [], []
print(f"{'row':21}{'n':>5}{'old':>9}{'main':>9}{'bun':>9}   mainB-mainA             bun-main                bun-old                 main-old")
for name, op, f, how, kind, memory in ROWS:
    need = PLANNED[kind]; ok = {k: v for k, v in D.get((op, f), {}).items() if all(a in v for a in ARMS)}
    if len(ok) < .9 * need and memory != 2: short.append(f'{name} {len(ok)}/{need}')
    if len(ok) < 10: (beside.append(f'{name}: too few rounds') if memory == 2 else None); continue
    jobs = {}; [jobs.setdefault(k[0], []).append({a: level(v[a], how) for a in ARMS}) for k, v in ok.items()]; jobs = list(jobs.values())
    c, bm, bo, mo = [compare(jobs, x, y) for x, y in ((['mainB'], ['mainA']), (['bun'], MAIN), (['bun'], ['old']), (MAIN, ['old']))]
    note = ''; decided = name not in UNDECIDED
    if decided and max(-c[1], c[2]) > 2.5:
        note += ' CONTROL FAILS'
        if memory == 2: beside.append(f'{name}: identical servers differ too much')
        else: control = False
    for t, against in ((bm, 'main'), (bo, 'old')):
        if memory == 2:
            if t[2] > 0: beside.append(f"{name} against {against}: {'LARGER' if t[3] > 0 else 'not shown to be at or below Node'}")
            continue
        if t[3] > 0: bad.append(f'{name} against {against}'); note += f' SLOWER/LARGER THAN {against.upper()}'
        elif t[1] > 0: suspect.append(f'{name} against {against}')
        if decided and t[2] > (0 if memory else 5): unsure.append(f'{name} against {against}')
    if mo[3] > 0: main_slower.append(name)
    med = [st.median(st.mean(r[a] for a in x) for g in jobs for r in g) for x in (['old'], MAIN, ['bun'])]
    print(f"{name:21}{len(ok):5}" + ''.join(f'{x:9.1f}' for x in med) + '   ' + ' '.join(f'{t[0]:+6.2f} [{t[1]:+6.2f},{t[2]:+6.2f}]  ' for t in (c, bm, bo, mo)) + ('' if decided else ' (not decidable, information)') + note)
for op in ('typingFlood', 'typingQuiet', 'ctrlC'):
    print('slow samples', op, {a: [sum(x > t for v in D.get((op, 'a'), {}).values() for p in v.get(a, []) for x in p) for t in (100, 250, 1000)] for a in ARMS}, '(over 100, 250, 1000 ms)')
for a, e in errs.items(): print('failed', a, len(e), e[:5])
extra = len(errs.get('bun', [])) - max(len(errs.get(a, [])) for a in ARMS if a != 'bun')
if extra > 0: bad.append(f'{extra} more failed operations')
if not why.get('bun', set()) <= set().union(*(why.get(a, set()) for a in ARMS if a != 'bun')): bad.append('other dialog answers')
for label, l in (('Regressions', bad), ('Not shown to be within the limit', unsure), ('Suspected, could be luck', suspect), ('Main Node slower or larger than the released server', main_slower), ('Too few rounds', short), ('Must be named beside the verdict', beside)): print(f'{label}:', ', '.join(l) or 'none')
print(chip.upper(), 'REGRESSION' if bad else 'NOT PROVEN' if short or not control or unsure else 'PASSES on the decidable rows')
