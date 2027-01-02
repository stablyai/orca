"""judge-own.py ROUNDS.jsonl base|fix: RULE-own.md."""
import collections, json, sys
rows = [json.loads(l) for l in open(sys.argv[1])]; arm = sys.argv[2]; lost = collections.Counter(); seen = collections.Counter(); bad = 0; broken = 0
STEPS = ['after the harm', 'closed', 'opened again', 'closed again', 'updated']
for r in rows:
    tag = f"{r['n']} {r['harm']} {r['end']}{' NO COPY' if r.get('nocopy') else ''}"
    if not r.get('harmed'): broken += 1; print(tag, 'broke before the harm, not counted:', r.get('error')); continue
    at = {a['what']: a for a in r['at']}; why = []; first = at.get('after the harm'); gone = None
    want = set((first or {}).get('shells', '').split())
    if len(want) < 5: why.append(f'{len(want)} shells after the harm')
    for s in STEPS:
        a = at.get(s)
        if not a: why.append(f'no "{s}": {r.get("error")}'); break
        if not want <= set(a['shells'].split()) and not gone: gone = s; why.append(f'terminals lost at "{s}"')
        if [x for x in a['daemon'] + a['host'] if x['on'] != 'disk'] or not a['daemon'] or not a['host']: why.append(f'{s}: ' + ', '.join(x['on'] for x in a['daemon'] + a['host']))
        if not all(x['helperThere'] for x in a['daemon']): why.append(f'{s}: helper file gone')
        if s in ('opened again', 'updated') and (a.get('works') is not True or not a.get('ticks', 0) > 0): why.append(f'{s}: new terminal {a.get("works")}, ticks {a.get("ticks")}')
    if at.get('updated', {}).get('version') != '1.4.901': why.append('not updated')
    print(tag, 'daemon on', (first or {}).get('daemon', [{}])[0].get('on') if first and first['daemon'] else None, '| good' if not why else why)
    if r.get('nocopy'): continue
    seen[r['harm']] += 1; lost[r['harm']] += gone is not None; bad += bool(why)
H = ['replaced', 'moved', 'deleted']; full = broken <= 3 and all(seen[h] == 6 for h in H)
print({h: f'{lost[h]} of {seen[h]} lost' for h in H}, 'broken before the harm', broken)
print('>>', 'NO ANSWER' if not full else ('PASS' if not bad else 'NO PASS') if arm == 'fix' else {h: 'fails as expected' if lost[h] >= 5 else 'PROVES NOTHING' for h in H})
