"""Judges lab/two/rule.txt: judge.py <dir with one folder per job> [--trial]"""
import collections, glob, json, os, sys
root, trial = sys.argv[1], '--trial' in sys.argv
SIZE = dict(control=1, still=2, natural=2, resize=2, leave=2) if trial else dict(control=3, still=10, natural=10, resize=6, leave=6)
part2 = '--os' in sys.argv
bad, void, slow = [], [], collections.Counter()
LINE = ('repeats', 'missing', 'changed')
EXTRA = ('nearRepeats', 'nearMissing', 'nearEvicted', 'nearBehind', 'textRepeats', 'textMissing', 'textChanged')
files = sorted(glob.glob(root + '/**/results.json', recursive=True))
print(len(files), 'sessions')
for f in files:
    d = json.load(open(f)); arm = d['arm']; name = '/'.join(f.split('/')[-3:-1]); two = d['second'] != 'none'
    say = lambda t: (bad if arm == 'both' else []).append(f'{name}: {t}')
    if not d['done']: void.append(f'{name}: not finished: {d.get("fatal", "")[:200]}')
    rounds = [r for r in d['rounds'] if not r['kind'].startswith('self-test')]
    n = collections.Counter(('still' if 'stands' in r['kind'] else 'leave' if 'away' in r['kind'] else 'resize' if r['kind'] == 'resized' else 'natural' if r['kind'] == 'natural' else 'control', r['victim']) for r in rounds)
    names = ['first'] + ([k for k in rounds[0]['viewers'] if k != 'first'] if two and rounds else [])
    if part2: want = {('still', 'first'): 10, ('natural', None): 5}
    else: want = {('control', None): SIZE['control'], ('natural', None): SIZE['natural'], **{(k, v): SIZE[k] for k in ('still', 'resize', 'leave') for v in names}}
    if dict(n) != want: void.append(f'{name}: rounds {dict(n)} instead of {want}')
    if two and len(set(d['setup'].get('same', [1, 2])[1:])) != 1: void.append(f'{name}: not the same shell')
    lost, sized, table = collections.Counter(), collections.Counter(), collections.defaultdict(collections.Counter)
    for r in rounds:
        where = f"round {r['n']} {r['kind']} {r['victim'] or ''}"
        if r.get('error') or not r.get('after'): say(f'{where}: {r.get("error") or "the next command did not show everywhere"}'); table['all']['error'] += 1
        if len({tuple(r.get('sizes', [])[i:i + 1]) for i in (0, 1)}) == 2 and len(r['sizes']) == 3 and r['sizes'][2] == r['sizes'][0]: sized[r['victim']] += 1
        for k in names:
            v = r['viewers'].get(k)
            if v is None: say(f'{where}: {k} not read'); continue
            t = table[k]; t['rounds'] += 1
            wrong = {x: v['lines'][x] for x in LINE if v['lines'][x]} | {x: v[x] for x in EXTRA if v.get(x)}
            if v['lines']['rows'] < 1000: wrong['few rows'] = v['lines']['rows']
            if r.get(k + 'NotShown'): wrong['end not shown'] = 1
            if wrong: t['wrong'] += 1; say(f'{where}: {k} {wrong}'); print('   ', arm, name, where, k, wrong)
            if 'stands' in r['kind'] and r['victim'] == k and v['lost']: lost[k] += 1
            if r['victim'] and k != r['victim'] and not r.get('cutsBoth') and r['kind'] != 'resized':
                if v['pictures'] or v['gaps'] or v['lost']: t['disturbed'] += 1; say(f"{where}: {k} disturbed, {v['pictures']} pictures, {v['gaps']} gaps")
                if not v['pause'] > 0: void.append(f'{name}: {where}: no pause measured for {k}')
                if v['pause'] > 1000: slow[arm] += 1; print('   ', arm, name, where, k, 'pause', v['pause'])
                t['longest pause'] = max(t['longest pause'], v['pause'])
    for k in names:
        if lost[k] < (1 if trial else 8): void.append(f'{name}: {k} really lost output in {lost[k]} rounds')
        if not part2 and sized[k] < (1 if trial else 5): void.append(f'{name}: {k} really resized the terminal in {sized[k]} rounds')
    print(name, 'lost', dict(lost), 'resized', dict(sized), {k: dict(t) for k, t in table.items()})
if slow['both'] > slow['main'] or (part2 and slow['both']): bad.append(f'pauses over 1 s: {dict(slow)}')
expected = 2 if part2 else 8
if len(files) != expected: void.append(f'{len(files)} sessions instead of {expected}')
print('pauses over 1 s', dict(slow)); print('BLOCKS:', *bad, sep='\n  '); print('VOID:', *void, sep='\n  ')
print('VERDICT', 'every limit met' if not bad and not void else 'NOT MET' if bad else 'VOID')
