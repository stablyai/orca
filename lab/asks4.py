"""Judges part 1 of pairs-rule-asks4.txt: python3 -I asks4.py <dir with the jobs> [--trial]. The reading of a flood and the proof for a spot are those of together.py."""
import collections, glob, json, os, re, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from exact_t import ends
DIR, TRIAL = sys.argv[1], '--trial' in sys.argv
KINDS, SIMPLE, SCREEN = ('status', 'attributes', 'cursor', 'mode'), ('status', 'attributes'), ('cursor', 'mode')
MODES = ('node-ab', 'bun-ab')


def proven(log, i):
    """Before entry i the app drew held output over a newer picture. Gives the position where that output starts, but only if the record shows that the server sent all of
    that spot once and in order: from the first block drawn that the picture already showed, up to i, each block starts where the last one or a picture ended. Else None."""
    pic = next((k for k in range(i - 1, -1, -1) if log[k][1] == 'picture'), None)
    if pic is None or not isinstance(log[pic][2], int): return None
    over = [x[2] for x in log[pic:i] if x[1] == 'held, now drawn' and isinstance(x[2], int) and x[2] <= log[pic][2] and not (x[3] is not None and x[3] >= x[2])]
    first = next((k for k in range(pic) if over and log[k][1] == 'output' and log[k][3] == over[0]), None)
    if first is None: return None
    at, ends = log[first][2], []
    for x in log[first:i]:
        if x[1] in ('across', 'shown', 'gaps'): return None
        # Blocks without a position may hold nothing but queries that the server handed back.
        if x[1] == 'no position' and (x[2] != len(x[3]) or re.sub(r'\x1b\[(5n|6n|c|\?2004\$p)', '', x[3])): return None
        if x[1] == 'picture': ends.append(x[2])
        if x[1] == 'output':
            if x[2] != at and x[2] not in ends: return None
            at = x[3]
    return log[first][2]


def proven_at_end(r, log, made_up=None):
    """How many of the repeats that the rows showed after the end are proven to be such held output: the number at which the second copy starts must stand where that output starts."""
    held = [k for k, x in enumerate(log) if x[1] == 'held, now drawn']
    starts = [s for s in {proven(log, k + 1) for k in held if k + 1 not in held} if s is not None]
    end = max((x[3] for x in log if x[1] in ('output', 'across', 'gaps', 'shown')), default=None)
    n = 0
    for k, i, rows in r['first']:
        if k != 'repeats' or not starts: continue
        v = None
        if i < r['rows'] and len(rows) > 2 and rows[2].isdigit(): v = int(rows[2])
        elif i == r['rows']: v = 1000000 - (r['rows'] - 1 - r['top'])
        if v is None or v == made_up: continue
        # Six digits and a line end are 8 characters; end marker, prompt and queries are less than 400.
        near = [s for s in starts if -100 <= end - s - 8 * (1000000 - v) <= 400]
        if near: starts.remove(near[0]); n += 1
    return n


t = collections.Counter()
share = collections.defaultdict(lambda: collections.defaultdict(lambda: [0, 0]))
events = collections.defaultdict(list)
for mode in MODES:
    jobs = sorted(glob.glob(f'{DIR}/asks4*-{mode}-*'))
    assert TRIAL or len(jobs) == 4, f'{mode}: {len(jobs)} jobs'
    for job in jobs:
        ds = sorted(glob.glob(job + '/[0-9]-*'))
        assert sorted(d.rsplit('-', 1)[1] for d in ds) == ['both', 'both', 'main', 'main'], f'void: {job}'
        for d in ds:
            arm, at = d.rsplit('-', 1)[1], f'{os.path.basename(job)} {os.path.basename(d)}'
            r = json.load(open(d + '/results.json'))['results']
            proof = [x for x in r if x['step'] in ('this app with this server', 'still the same server')]
            assert len(proof) == 2 and all(x['ok'] for x in proof) and proof[0]['notes']['pid'] == proof[1]['notes']['pid'], f'void: {d}'
            n, = [x['notes'] for x in r if 'paired flood' in x['step']]
            size = len(n['starts'])
            asking = [i for i in range(size) if i % 3]
            assert (TRIAL or size == 45) and size == len(n['lines']) == len(n['pos']) == len(n['prompts']) and len(asking) == len(n['asked']) == len(n['queries']), f'void: {d}'
            assert n['checks']['repeats']['repeats'] == n['checks']['missing']['missing'] == 1, f'void: {d}'
            t[arm, 'floods'] += size
            for i, (q, w, under) in enumerate(zip(n['lines'], n['pos'], n['prompts'])):
                own = late = 0
                if w[13]:
                    log = json.load(open(f'{d}/behind-{i}.json'))['log']
                    own = min(w[13], sum(proven(log, k) is not None for k, x in enumerate(log) if x[1] == 'nearBehind'))
                if q[1] and os.path.exists(f'{d}/odd-{i}.json'):
                    o = json.load(open(f'{d}/odd-{i}.json')); late = min(q[1], proven_at_end(o['r'], o['log']))
                t[arm, 'repeats proven to be drawn twice by the app'] += own + late
                bad = {'repeated lines': q[1] - late + w[6] + w[13] - own, 'missing lines': q[2] + w[7], 'changed lines': q[3], 'jumps after output that the app threw away': w[8], 'blocks across a picture': w[1], 'gaps': w[3]}
                for k, v in bad.items(): t[arm, 'floods with ' + k] += v > 0
                t[arm, 'pictures'] += w[0]
                stray = under is None or len(under) != 1 or not under[0].rstrip().endswith('$')
                t[arm, 'floods with more than the prompt under the end marker'] += stray
                if stray or any(bad.values()): print('  FLOOD', at, i, {k: v for k, v in bad.items() if v}, 'under the marker', json.dumps(under)[:300])
            t[arm, 'gaps outside a flood'] += n['gapsAtFirst'] + len(n['outside'])
            if n['gapsAtFirst'] or n['outside']: print('  OUTSIDE A FLOOD', at, n['gapsAtFirst'], n['outside'])
            for x in n.get('found', []):
                r1 = x['r']; print('  SELF-TEST', at, json.dumps(x)[:500])
                for k in ('repeats', 'missing', 'changed'): t[arm, 'faults in the self-test beyond the made-up one'] += r1[k] > (x['check'] == k)
            for b in n['bad']: print('  BAD', at, json.dumps(b)[:500])
            t[arm, 'unfinished floods'] += sum(b['froze'] for b in n['bad'])
            for i, a, q in zip(asking, n['asked'], n['queries']):
                try: a = json.loads(a)
                except ValueError:
                    t[arm, 'floods without a record of the program'] += 1; print('  NO RECORD', at, i, str(a)[:200]); continue
                assert all(a['asked'][k] == 8 for k in KINDS), f'void: {d} flood {i}'
                odd = a['rest'] != "b''"
                t[arm, 'floods in which the program got other text'] += odd
                came = {k: q['got'][k] + q['back'][k] for k in KINDS}
                for k in KINDS:
                    t[arm, k, 'asked'] += 8; t[arm, k, 'came with its place'] += q['got'][k]; t[arm, k, 'handed back'] += q['back'][k]; t[arm, k, 'answered'] += a['answered'][k]
                    t[arm, k, 'never came'] += max(0, 8 - came[k]); t[arm, k, 'came twice'] += max(0, came[k] - 8); t[arm, k, 'answered twice'] += max(0, a['answered'][k] - 8)
                    t[arm, mode, 'handed back'] += q['back'][k]
                    if k in SCREEN: t[arm, mode, 'cursor or mode handed back'] += q['back'][k]; s = share[job, 'screen'][arm]; s[0] += max(0, 8 - came[k]); s[1] += 8
                    s = share[job, 'answers'][arm]; s[0] += max(0, 8 - a['answered'][k]); s[1] += 8
                t[arm, 'queries cut by a picture, kind not known'] += q['got']['unclear'] + q['back']['unclear']
                t[arm, mode, 'before the first picture'] += q['before']; t[arm, mode, 'after the last picture'] += q['after']
                if odd or any(came[k] != 8 for k in SIMPLE) or any(came[k] > 8 or a['answered'][k] > 8 for k in KINDS): print('  QUERIES', at, i, json.dumps(dict(came=came, answered=a['answered'], rest=a['rest'])))
            ev = [x for x in r if x['step'].startswith('event during')]
            assert len(ev) == 5, f'void: {d} has {len(ev)} events'
            for x in ev:
                events[arm].append(x['ok'])
                if not x['ok']: print('  EVENT', at, x['step'], json.dumps(x['notes'])[:900], x.get('error'))
for arm in ('main', 'both'):
    print(arm, {k[1]: v for k, v in t.items() if k[0] == arm and len(k) == 2}, 'events', f'{sum(events[arm])}/{len(events[arm])}')
    for x in (*KINDS, *MODES): print('  ', arm, x, {k[2]: v for k, v in t.items() if k[:2] == (arm, x)})
b = lambda k: t['both', k]
checks = {f'both: no {k}': b(k) == 0 for k in ('floods with repeated lines', 'floods with missing lines', 'floods with changed lines', 'floods with jumps after output that the app threw away', 'floods with blocks across a picture', 'floods with gaps', 'gaps outside a flood',
    'faults in the self-test beyond the made-up one', 'unfinished floods', 'floods without a record of the program', 'floods in which the program got other text', 'floods with more than the prompt under the end marker')}
for k in SIMPLE: checks[f'both: every {k} query came exactly once'] = t['both', k, 'never came'] == t['both', k, 'came twice'] == 0
for k in SCREEN: checks[f'both: no {k} query came twice'] = t['both', k, 'came twice'] == 0
for k in KINDS: checks[f'both: no {k} query answered twice'] = t['both', k, 'answered twice'] == 0
for what, name in (('screen', 'cursor and mode queries that never came'), ('answers', 'queries without an answer')):
    d = [v['both'][0] / v['both'][1] - v['main'][0] / v['main'][1] for (job, w), v in share.items() if w == what]
    m, lo, hi = ends(d)
    print(f'share of {name}: both against main in {len(d)} jobs {m:+.2%} ({lo:+.2%} to {hi:+.2%})')
    checks[f'both: {name}, no worse than main'] = hi <= 0.05 and lo <= 0
checks['both: new output after every event'] = all(events['both'])
there = {'main: at least 20 floods with repeats': t['main', 'floods with repeated lines'] >= 20}
for m in MODES:
    for k in ('before the first picture', 'after the last picture', 'handed back'): there[f'{m}: at least 20 queries {k}'] = t['both', m, k] >= 20
    there[f'{m}: a cursor or mode query handed back'] = t['both', m, 'cursor or mode handed back'] > 0
for k, v in checks.items(): print('pass' if v else 'MISS', k)
for k, v in there.items(): print('there    ' if v else 'NOT THERE', k)
print('PASS' if all(checks.values()) else 'MISSED', '' if all(there.values()) else '(the case was not there everywhere, see above)')
