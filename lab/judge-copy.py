"""judge-copy.py ROUNDS.jsonl NEWSHA: RULE-copy.md."""
import json, sys
rows = [json.loads(l) for l in open(sys.argv[1])]; sha = sys.argv[2]
new = lambda r, s: [c for c in s['copies'] if c not in r['before']['copies']]
ok = {False: 0, True: 0}; seen = {False: 0, True: 0}; gaps = {False: [], True: []}
for r in rows:
    if not r.get('clicked'): print(r['n'], 'setup failed, not counted:', r.get('error')); continue
    slow = r['slow']; seen[slow] += 1; bad = []
    if r.get('error'): bad.append('error ' + r['error'][:200])
    else:
        ev = r['events']; first = next(e for e in ev if [p for p in e['mains'] if p not in r['before']['mains']])
        start = next((e['t'] for e in ev if e['unpacking']), None)
        if start is None: bad.append('no unpack seen')
        else: gaps[slow].append(round(r['oldExit'] - start, 2))
        if r['from'] != '1.4.900' or r['to'] != '1.4.901' or r['sha'] != sha: bad.append('not the new build')
        if not (r['same'] and r['sameLater'] and r.get('works')): bad.append('terminals')
        if r['after']['lock'] or len(new(r, r['after'])) != 1: bad.append('lock or copy 30 s later')
        on = [c for c in new(r, r['after']) if len(r['after']['daemon']) == 1 and r['after']['daemon'][0].startswith(c + '/')]
        if not on: bad.append(f"daemon on {r['after']['daemon']}")
        if slow:
            if start is not None and not 7 <= r['oldExit'] - start <= 12: bad.append(f"old app ended {r['oldExit'] - start:.1f} s after the unpack began")
            if new(r, first): bad.append('not slow: the copy was ready')
        elif len(new(r, first)) != 1 or [e for e in ev if e['t'] > first['t'] and e['unpacking']]: bad.append('copy not ready at the first start')
    ok[slow] += not bad; print(r['n'], 'slow' if slow else 'fast', 'ok' if not bad else bad)
for s in (False, True): print('slow' if s else 'fast', f'{ok[s]} of {seen[s]}', 'unpack began to old app gone, s:', sorted(gaps[s]))
print('>>', 'PASS' if seen[False] >= 20 and seen[True] >= 4 and ok == seen else 'NO PASS')
