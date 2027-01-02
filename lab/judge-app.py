"""judge-app.py DIR KIND VERSION: RULE-app.md over the downloaded results of one run."""
import glob, json, re, statistics as S, sys
T = {2: 12.71, 3: 4.303, 4: 3.182, 5: 2.776, 6: 2.571, 7: 2.447, 8: 2.365, 9: 2.306, 10: 2.262}
kind, data, lost, WANT = sys.argv[2], {}, [], {}
for f in glob.glob(f'{sys.argv[1]}/app-{kind}-*/*/results.json'):
    _, chip, rnd, arm = re.search(r'app-(\w+)-(\w+)-(\w+)/\d+-(\w+)/', f).groups()
    st = {r['step']: r for r in json.load(open(f))['results']}
    bad = [(k, r.get('error', '')[:150]) for k, r in st.items() if not r['ok']]
    b = st.get('still the right daemon', {}).get('notes', {}).get('build', {})
    if not bad and (not b.get('version') or (WANT.setdefault(chip, (b['version'], b['sha'])) != (b['version'], b['sha'])) or b['version'] != sys.argv[3]): bad = [('build', b)]
    if bad or 'still the right daemon' not in st: lost.append((chip, rnd, arm, bad))
    else: data.setdefault(chip, {}).setdefault(rnd, {})[arm] = {k: r['notes'] for k, r in st.items()}
print('sessions lost:', lost or 'none')
def iv(x): m = S.mean(x); h = T[len(x)] * S.stdev(x) / len(x) ** .5; return m, m - h, m + h
big = lambda v: [20000 if x < 0 else x for x in v]
med, p95 = (lambda v: S.median(big(v))), (lambda v: sorted(big(v))[int(len(v) * .95)])
MEM = [('rest', 'rest'), ('with helpers', 'helpers running'), ('rest after use', 'rest after use')]
total = lambda o: o['all']['ram'] + o['all']['swap']
slow = lambda ms: (lambda n: max(ms, n / 10))
LINES = [(f'memory: {n}', lambda a, k=k: total(a[k]), lambda n: 5, 'mem') for n, k in MEM] + [
 ('first key after 90 s', lambda a: med(a['use after rests']['first']), slow(5), 'max'),
 ('first key after 6.5 min', lambda a: S.mean(big(a['first key after the first rest']['first'] + a['first key after it']['first'] + a['two more long rests']['first'])), slow(5), 'max'),
 ('key beside a flood, median', lambda a: med(a['typing beside a flood']['keys']), slow(5), 'max'),
 ('key beside a flood, 95th', lambda a: p95(a['typing beside a flood']['keys']), slow(5), 'max'),
 ('new terminal', lambda a: med(a['use after rests']['terminal']), slow(20), 'max'),
 ('daemon start', lambda a: med(a['starts']['ready']), slow(20), 'max'),
 ('1,000,000 lines', lambda a: med(a['the same output']['ms']), slow(0), 'max'),
 ('CPU at rest (ms)', lambda a: a['rest']['cpu'], slow(100), 'max'),
 ('CPU of the output (ms)', lambda a: a['the same output']['cpu'], slow(100), 'max')]
SHOWN = []
for n, k in MEM:
    SHOWN += [(f'{n}: {w}', lambda a, k=k, g=g: g(a[k])) for w, g in (('private', lambda o: o['all']['own']), ('program pages', lambda o: o['all']['program']), ('service alone', lambda o: o['service']['ram']), ('kernel, group', lambda o: o['group']['now']), ('kernel, group private', lambda o: o['group']['anon']), ('kernel, group files', lambda o: o['group']['file']), ('MemAvailable', lambda o: o['machine']['MemAvailable']), ('Slab', lambda o: o['machine']['Slab']), ('PageTables', lambda o: o['machine']['PageTables']))]
SHOWN += [('later keys', lambda a: med(a['use after rests']['next'])), ('app usable', lambda a: med(a['starts']['usable'])), ('first keys over 50 ms', lambda a: sum(x > 50 or x < 0 for x in a['use after rests']['first'] + a['first key after it']['first']))]
fm = lambda i: f'{i[0]:+8.1f} [{i[1]:+7.1f}, {i[2]:+7.1f}]'
for chip in sorted(data):
    rs = {r: a for r, a in data[chip].items() if set(a) >= {'node', 'node2', 'bun', 'bun2'}}
    print(f'\n== {kind} {chip}: {len(rs)} complete runners'); verdict = []
    if len(rs) < 2: print('NO ANSWER'); continue
    def row(name, g, lim=None, how=None):
        v = [{k: g(a[k]) for k in ('node', 'node2', 'bun', 'bun2')} for a in rs.values()]
        d = iv([(x['bun'] + x['bun2'] - x['node'] - x['node2']) / 2 for x in v]); c = iv([(x['node2'] - x['node'] + x['bun2'] - x['bun']) / 2 for x in v]); n = S.mean([(x['node'] + x['node2']) / 2 for x in v]); b = S.mean([(x['bun'] + x['bun2']) / 2 for x in v]); w = ''
        if lim:
            l = lim(n); w = 'UNANSWERED (noise)' if max(-c[1], c[2]) > l else 'WORSE' if d[1] > l else 'not worse' if d[2] <= l else 'UNANSWERED'
            if how == 'mem': w += ', SAVES' if d[2] < 0 else ', no saving shown'
            verdict.append((name, w)); w += f' (limit {l:.1f})'
        print(f'{name:38} node {n:8.1f}  bun {b:8.1f}  diff {fm(d)}  no-change {fm(c)}  {w}'); return d
    for l in LINES: row(*l)
    print('-- shown'); veto = [n for n, g in SHOWN if 'MemAvailable' in n and row(n, g)[2] < -5]
    for n, g in SHOWN:
        if 'MemAvailable' not in n: row(n, g)
    ok = all(w.startswith('not worse') and 'no saving' not in w for _, w in verdict) and not veto and len(rs) >= 9
    print(f'>> {kind} {chip}:', 'PASS' if ok else 'NO PASS', [x for x in verdict if x[1] not in ('not worse', 'not worse, SAVES')], 'veto', veto)
