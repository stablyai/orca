"""Judges lab/two/rule-mac.txt: judge_mac.py <folder of the job> [forced rounds] [natural rounds]"""
import collections, json, re, sys
from datetime import datetime
D = sys.argv[1]; STILL, NATURAL = (int(x) for x in (sys.argv[2:4] or (14, 5)))
LINE = ('repeats', 'missing', 'changed'); EXTRA = ('nearRepeats', 'nearMissing', 'nearEvicted', 'nearBehind')
d = json.load(open(D + '/results.json')); cores = open(D + '/cores.txt').read()
c = [int(x) for x in open(D + '/clock.txt').read().split()]; skew = (c[1] - c[0], c[3] - c[2])
print('clock of the Linux host against the Mac', skew, 's')
bad, void, held = [], [], []; SERVERS = {str(d['setup'][k]['pid']) for k in ('host', 'hostAfter') if d.get('setup', {}).get(k)}
crashes = []
for t, comm, pid, ip in re.findall(r'^AT (\S+) (\S+)\[(\d+)\]: segfault at \w+ ip (\w+)', cores, re.M):
    own = re.search(rf'^CRASH \S+\[{pid}\]:.*\n((?:   .*\n)*)', cores, re.M); text = own[1] if own else ''
    core = re.search(rf'^== /cores/\S+\.{pid} .*\n((?:(?!== /cores/).*\n?)*)', cores, re.M)
    proof = {'no memory of its own there': 'ip in no memory of its own' in text, "a library's code in another process": bool(re.search(r'ip in the map of \d+ \(ANOTHER process\).* r-xp .*/lib\S*\.so', text)), 'its own table is right': bool(core and 'TABLE PROOF yes' in core[1])}
    at = datetime.fromisoformat(t.replace(',', '.')).timestamp()
    crashes.append((at - max(skew) - 2, at - min(skew) + 2, comm, pid, all(proof.values()))); print('crash', t, comm, pid, proof)
other = [l for l in re.findall(r'Daemon process (?:\d+ exited|died).*', open(D + '/host-end.txt').read()) if 'SIGSEGV' not in l]
if other: bad.append(f'the terminal process ended otherwise: {other}')
rounds = d['rounds']; start = [int(re.sub(r'^r\d+x', '', r['id']), 36) / 1000 for r in rounds] + [c[2]]
n = collections.Counter('still' if 'stands' in r['kind'] else r['kind'] for r in rounds)
if (n['still'], n['natural'], len(rounds)) != (STILL, NATURAL, STILL + NATURAL + 2): void.append(f'rounds {dict(n)}')
if d['arm'] != 'both': void.append('not the build of both')
used, voided, lost, clean = set(), 0, 0, 0
for i, r in enumerate(rounds):
    hit = [k for k, x in enumerate(crashes) if x[0] < start[i + 1] and x[1] > start[i]]; used |= set(hit)
    where = f"round {r['n']} {r['kind']}"
    if hit and all(crashes[k][4] for k in hit):
        if r['kind'].startswith('self-test'): void.append(f'{where}: a crash in the self-test')
        held += [f'{where}: crash of process {crashes[k][3]}, not the server' for k in hit if crashes[k][3] not in SERVERS]
        voided += 1; print('  VOIDED', where); continue
    if hit: bad.append(f'{where}: a crash without the proof that the machine made it')
    if r['kind'].startswith('self-test'): continue
    v = r['viewers'].get('first')
    if r.get('error') or not r.get('after') or r.get('firstNotShown') or v is None: bad.append(f"{where}: {r.get('error') or r.get('firstNotShown') or 'no next command'}"[:200]); continue
    wrong = {x: v['lines'][x] for x in LINE if v['lines'][x]} | {x: v[x] for x in EXTRA if v.get(x)}
    if v['lines']['rows'] < 1000: wrong['few rows'] = v['lines']['rows']
    if wrong: bad.append(f'{where}: {wrong}')
    clean += not wrong; lost += 'stands' in r['kind'] and v['lost'] > 0
if set(range(len(crashes))) - used: void.append('a crash outside the rounds')
if voided > 2: void.append(f'{voided} rounds voided, at most 2')
if lost < 8: void.append(f'{lost} forced rounds with a real loss')
server = [x for x in crashes if x[3] in SERVERS and x[4]]
if not d['done'] and not (server and 'the server is another process' in d.get('fatal', '')): (bad if 'another process' in d.get('fatal', '') else void).append(f"not finished: {d.get('fatal', '')[:200]}")
print(f'{clean} clean rounds, {lost} forced with a real loss, {voided} voided, {len(crashes)} crashes')
print('BLOCKS', *bad, sep='\n  '); print('VOID', *void, sep='\n  ')
print('HELD', *held, sep='\n  ')
print('VERDICT', 'NOT MET' if bad else 'VOID' if void else 'HELD for the coordinator' if held else 'every limit met')
