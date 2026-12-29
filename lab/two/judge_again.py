"""Judges lab/two/rule-again.txt: judge_again.py <dir> [--trial]"""
import collections, glob, json, sys
root, trial = sys.argv[1], '--trial' in sys.argv
W = dict(leave=2, steady=1, fresh=1, quiet=1) if trial else dict(leave=20, steady=10, fresh=3, quiet=2)
KIND = {'away and back': 'leave', 'away and back, steady': 'steady', 'first connect, while it runs': 'fresh', 'first connect, quiet': 'quiet'}
LINE = ('repeats', 'missing', 'changed')
EXTRA = ('nearRepeats', 'nearMissing', 'nearEvicted', 'nearBehind', 'textRepeats', 'textMissing', 'textChanged')
recovery = collections.Counter()
bad, void, slow, total, joints = [], [], collections.Counter(), collections.defaultdict(collections.Counter), collections.defaultdict(collections.Counter)
files = sorted(glob.glob(root + '/**/results.json', recursive=True))
for f in files:
    d = json.load(open(f)); arm = d['arm']; name = '/'.join(f.split('/')[-3:-1])
    say = lambda t: (bad if arm == 'both' else []).append(f'{name}: {t}')
    if not d['done']: void.append(f'{name}: not finished: {d.get("fatal", "")[:300]}')
    rounds = [r for r in d['rounds'] if not r['kind'].startswith('self-test')]
    if not rounds: continue
    second = next(k for r in rounds for k in r['viewers'] if k != 'first')
    n = collections.Counter((KIND[r['kind']], r['victim']) for r in rounds)
    want = {(k, v): W[k] for k in ('leave', 'steady') for v in ('first', second)} | {(k, second): W[k] for k in ('fresh', 'quiet')}
    if dict(n) != want: void.append(f'{name}: rounds {dict(n)} instead of {want}')
    if len(set(d['setup'].get('same', [1, 2])[1:])) != 1: void.append(f'{name}: not the same shell')
    for r in rounds:
        kind = KIND[r['kind']]; where = f"round {r['n']} {r['kind']} {r['victim']}"
        if r.get('error') or not r.get('after'): say(f'{where}: {r.get("error") or "the next command did not show everywhere"}'); print('   ', arm, name, where, 'ERROR', r.get('error'))
        for k in ('first', second):
            v = r['viewers'].get(k); t = total[arm, kind, 'window' if k != 'phone' else 'phone', 'came back' if k == r['victim'] else 'cut with it' if r.get('cutsBoth') else 'stayed']
            t['rounds'] += 1
            if v is None: say(f'{where}: {k} not read'); t['not read'] += 1; continue
            wrong = {x: v['lines'][x] for x in LINE if v['lines'][x]} | {x: v[x] for x in EXTRA if v.get(x)}
            if v['lines']['rows'] < 1000: wrong['few rows'] = v['lines']['rows']
            if r.get(k + 'NotShown'): wrong['end not shown'] = 1
            known = False
            if k == 'phone':
                if not v['blocksWithPosition']: void.append(f'{name}: {where}: no positions on the phone')
                t['behind the first picture'] += v['firstBehind']; t['recovery pictures'] += v['recoveries']
                if v['firstBehind']: say(f"{where}: phone got {v['firstBehind']} blocks that start before its first picture's end")
                # rule: only repeats, each right after a recovery picture, and no block behind the first picture
                known = bool(wrong) and set(wrong) <= {'repeats', 'nearRepeats', 'textRepeats'} and v['recoveries'] > 0 and not v['firstBehind'] and bool(v['faultsAfter']) and set(v['faultsAfter']) == {'recovery'}
            if known: recovery[arm] += 1; t['known recovery repeat'] += 1; print('   ', arm, name, where, k, 'KNOWN', wrong)
            elif wrong: t['wrong'] += 1; say(f'{where}: {k} {wrong}'); print('   ', arm, name, where, k, wrong, v['lines']['first'][:1])
            if k != r['victim'] and not r.get('cutsBoth'):
                if v['pictures'] or v['gaps'] or v['lost']: t['disturbed'] += 1; say(f"{where}: {k} disturbed, {v['pictures']} pictures, {v['gaps']} gaps")
                if not v['pause'] > 0: void.append(f'{name}: {where}: no pause measured for {k}')
                if v['pause'] > 1000: slow[arm] += 1
                t['longest pause'] = max(t['longest pause'], v['pause'])
            elif k == 'first' or second == 'second':
                if v.get('joint'):
                    S = v['joint'][0][2]; j = joints[arm, kind]; j['pictures'] += 1
                    old = [e for e in v['joint'][1:] if e[1] in ('shown', 'across')]
                    for e in old: j[e[1]] += 1
                    if arm == 'both' and old: say(f'{where}: {k} got {old[0]} after the picture at {S}')
                else: joints[arm, kind]['no picture seen'] += 1
print('known recovery-picture repeats on the phone', dict(recovery))
if recovery['both'] > recovery['main']: bad.append(f'more recovery-picture repeats on the phone than main: {dict(recovery)}')
if slow['both'] > slow['main']: bad.append(f'pauses over 1 s: {dict(slow)}')
for k, t in sorted(total.items()): print(*k, dict(t))
for k, t in sorted(joints.items()): print('after the picture of a connect', *k, dict(t))
if len(files) != 8: void.append(f'{len(files)} sessions instead of 8')
print('main shows the case:', joints['main', 'leave']['shown'] + joints['main', 'leave']['across'] > 0)
print('BLOCKS:', *bad, sep='\n  '); print('VOID:', *void, sep='\n  ')
print('VERDICT', 'every limit met' if not bad and not void else 'NOT MET' if bad else 'VOID')
