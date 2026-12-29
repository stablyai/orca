"""Judges the forced case of pairs-rule-drop.txt: python3 -I forced.py <dir with the jobs> [--trial]
Artifacts <run>-forced-<server>-<part> hold four pairs a job, <run>-forcedold-<server>-<part> the extra jobs for the old app."""
import collections, glob, json, math, os, statistics as st, sys
DIR, TRIAL = sys.argv[1], '--trial' in sys.argv
ARMS, FIXED = ('main', 'fix', 'oldapp', 'oldserver', 'oldmain'), ('fix', 'oldapp')
SETS = {'forced': {'main', 'fix', 'oldapp', 'oldserver'}, 'forcedold': {'main', 'oldapp', 'oldmain'}}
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
        if x[1] == 'no position' and (x[2] != len(x[3]) or x[3].replace('\x1b[5n', '').replace('\x1b[c', '')): return None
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
seen = collections.Counter()
events = collections.defaultdict(list)
asks, back = (collections.defaultdict(lambda: collections.defaultdict(list)) for _ in range(2))
worse = {}
every = collections.defaultdict(dict)
for mode in ('node-ab', 'bun-ab', 'bun-daemon-ab'):
    jobs = [(k, j) for k in SETS for j in sorted(glob.glob(f'{DIR}/*{k}-{mode}-*'))]
    assert TRIAL or [sum(k == x for k, j in jobs) for x in SETS] == [4, 4], f'{mode}: {len(jobs)} jobs'
    for kind, job in jobs:
        ds = sorted(glob.glob(job + '/[0-9]-*'))
        assert sorted(d.rsplit('-', 1)[1] for d in ds) == sorted(ARMS if TRIAL and len(ds) == 5 else SETS[kind]), f'void: {job}'
        for d in ds:
            arm = d.rsplit('-', 1)[1]
            r = json.load(open(d + '/results.json'))['results']
            proof = [x for x in r if x['step'] in ('this app with this server', 'still the same server')]
            assert len(proof) == 2 and all(x['ok'] for x in proof), f'void: {d}'
            n, = [x['notes'] for x in r if 'paired flood' in x['step']]
            size = len(n['starts'])
            assert (TRIAL or size == 45) and size == len(n['lines']) == len(n['pos']) and len(n['asked']) == size - (size + 2) // 3, f'void: {d}'
            t[arm, 'floods'] += size
            assert n['checks']['repeats']['repeats'] == n['checks']['missing']['missing'] == 1, f'void: {d}'
            count = 0
            for i, (q, w) in enumerate(zip(n['lines'], n['pos'])):
                own = 0
                if w[13]:
                    log = json.load(open(f'{d}/behind-{i}.json'))['log']
                    own = sum(proven(log, k) is not None for k, x in enumerate(log) if x[1] == 'nearBehind')
                    print('  OVERDRAWN', os.path.basename(job), os.path.basename(d), 'flood', i, f'{own} of {w[13]} proven', [x[2] for x in log if x[1] == 'nearBehind'])
                unproven = max(0, w[13] - own)
                late = 0
                if q[1]:
                    f = f'{d}/odd-{i}.json'
                    if os.path.exists(f): o = json.load(open(f)); late = min(q[1], proven_at_end(o['r'], o['log']))
                    print('  AT THE END', os.path.basename(job), os.path.basename(d), 'flood', i, f'{late} of {q[1]} repeats proven to be the app\'s own')
                    t[arm, 'repeats at the end, proven the app\'s own'] += late; t[arm, 'repeats at the end, else'] += q[1] - late
                t[arm, 'overdrawn by the app, proven'] += own
                t[arm, 'overdrawn, no proof: counted as repeats'] += unproven
                if kind == 'forcedold': t[arm, 'forcedold floods'] += 1; t[arm, 'forcedold own'] += own + late; count += own + unproven + w[6] + q[1]
                for k, v in zip(('repeats', 'missing', 'changed'), (q[1] - late + w[6] + unproven, q[2] + w[7], q[3])):
                    t[arm, k] += v > 0
                    t[arm, mode, k] += v > 0
                t[arm, 'of these at the end'] += sum(q[1:4]) > 0
                for k, v in zip(('pictures', 'across', 'shown', 'gaps', 'blocks', 'joints read', '', '', 'joints after output that the app threw away', 'times the app threw held output away', 'crossings drawn', 'crossings already in a newer picture', 'crossings that the app threw away', 'joints where the app drew held output over a newer picture'), w):
                    t[arm, k] += v
                if len(w) > 10 and w[10]: t[arm, 'floods with a crossing drawn'] += 1; t[arm, '  and a repeat read there'] += w[6] + unproven > 0
                t[arm, mode, 'pictures'] += w[0]
                t[arm, mode, 'across'] += w[1]
            # What the self-test found beyond its made-up fault counts like a flood's.
            for x in n.get('found', []):
                o = json.load(open(f"{d}/check-{x['check']}-{x['tries']}.json"))
                r1 = x['r']; more = r1['repeats'] - (x['check'] == 'repeats')
                own = min(more, proven_at_end(r1, o['log'], 999490 if x['check'] == 'repeats' else None))
                print('  SELF-TEST', os.path.basename(job), os.path.basename(d), json.dumps(x)[:500], f'{own} of {more} repeats proven')
                t[arm, 'repeats'] += more > own; t[arm, 'missing'] += r1['missing'] > (x['check'] == 'missing'); t[arm, 'changed'] += r1['changed'] > 0
                t[arm, 'repeats in the self-test'] += more
                count += more
                if kind == 'forcedold': t[arm, 'forcedold own'] += own
            if kind == 'forcedold': t[arm, 'forcedold all'] += count; every[os.path.basename(job)][arm] = count / size
            for q in n['queries']:
                asks[os.path.basename(job)][arm].append(q)
            t[arm, 'unfinished'] += sum(b['froze'] for b in n['bad'])
            for a in n['asked']:
                w = a.split(' ', 4)
                t[arm, 'queries'] += 11
                t[arm, 'answers'] += int(w[1]) if len(w) > 1 else 0
                t[arm, 'answers: status'] += int(w[3]) if len(w) > 3 else 0
                back[os.path.basename(job)][arm].append((int(w[3]), int(w[1]) - int(w[3])) if len(w) > 4 else (0, 0))
                bad = len(w) < 5 or w[0] != '11' or w[1] != '11' or w[4] != "b''"
                t[arm, 'floods with a wrong count of answers'] += bad
                if bad: print('  ANSWERS', os.path.basename(job), os.path.basename(d), a)
            for o in n['odd']:
                seen[arm] += 1
                if arm in FIXED or seen[arm] <= 5: print('  ODD', os.path.basename(job), os.path.basename(d), json.dumps(o)[:500])
            ev = [x for x in r if x['step'].startswith('event during')]
            assert len(ev) == 5, f'void: {d} has {len(ev)} events'
            for x in ev:
                events[arm, x['step'].split(': ')[1]].append(x['ok'])
                if not x['ok']: print('  EVENT', os.path.basename(job), os.path.basename(d), x['step'], json.dumps(x['notes'])[:900], x.get('error'))
# The self-test of the first job forced-bun-ab-1 (run 52433348830) found one more repeat; no positions were kept in it.
if not TRIAL: t['oldapp', 'repeats'] += 1; t['oldapp', 'repeats, cause not recorded'] += 1
# Six status and five attributes queries in each such flood. Where was an answer lost?
for a in ARMS:
    for i, kind in enumerate(('ESC[5n', 'ESC[c')):
        c = collections.Counter()
        for job in asks:
            for q, g in zip(asks[job].get(a, []), back[job].get(a, [])):
                want, got, sent, held = 6 - i, q[i], q[i + 2], q[i + 4]
                c['asked'] += want; c['answered'] += g[i]
                c['lost before the app'] += max(0, want - got); c['reached the app twice'] += max(0, got - want)
                c['lost in the app'] += max(0, got - sent); c['  held there and already in a picture'] += held; c['  held there over 512 KB and thrown away'] += q[i + 6]
                if len(q) > 8:
                    given, made = q[i + 8], q[i + 10]
                    c['  not given to the terminal, else'] += max(0, got - given - held - q[i + 6]); c['  given, but the terminal made no answer'] += max(0, given - made); c['  answer made, but not let out'] += max(0, made - sent)
                c['answered twice by the app'] += max(0, sent - got); c['lost after the app'] += max(0, sent - g[i])
        t[a, 'not exactly once at the app'] += c['lost before the app'] + c['reached the app twice']
        t[a, 'too many answers'] += c['answered twice by the app'] + max(0, c['answered'] - c['asked'])
        print('QUERIES', a, kind, dict(c))
share = lambda job, a: sum(map(sum, back[job][a])) / (11 * len(back[job][a]))
for a in ('fix', 'oldapp', 'oldmain'):
    d = [share(job, 'main') - share(job, a) for job in back if a in back[job]]
    if len(d) < 2: continue
    m, df = st.mean(d), len(d) - 1
    x = 1.644854 + (1.644854**3 + 1.644854) / (4 * df)
    worse[a] = m + x * st.stdev(d) / math.sqrt(len(d))
    print(f'{a}: share of queries without an answer, against main in the same {len(d)} jobs: {m:+.1%}, upper end {worse[a]:+.1%}')
for a in ARMS:
    for mode in ('node-ab', 'bun-ab', 'bun-daemon-ab'): print(a, mode, {k[2]: v for k, v in t.items() if k[:2] == (a, mode) and len(k) == 3})
    print(a, {k[1]: v for k, v in t.items() if k[0] == a and len(k) == 2}, {e: f'{sum(v)}/{len(v)}' for (x, e), v in events.items() if x == a})
checks = {'repeats are common on main (at least 20 floods)': t['main', 'repeats'] >= 20}
for a in FIXED:
    for k in ('repeats', 'missing', 'changed', 'across', 'gaps', 'not exactly once at the app', 'too many answers', 'unfinished'):
        checks[f'{a}: no {k}'] = t[a, k] == 0
    checks[f'{a}: answers no worse than main (upper end at most 5 points)'] = worse[a] <= 0.05
    checks[f'{a}: new output shown after every event'] = all(all(v) for (x, e), v in events.items() if x == a)
own = {a: t[a, 'forcedold own'] / max(1, t[a, 'forcedold floods']) for a in ('oldapp', 'oldmain')}
print('lines repeated by the old app itself, in 100 floods:', {a: round(100 * v, 2) for a, v in own.items()}, 'and with all other repeats:', {a: round(100 * t[a, 'forcedold all'] / max(1, t[a, 'forcedold floods']), 2) for a in own})
checks['oldapp: the old app repeats no more by itself than with the server of main'] = own['oldapp'] <= own['oldmain']
for k, v in checks.items(): print('pass' if v else 'MISS', k)
print('PASS' if all(checks.values()) else 'MISSED')

# The merge criterion of the coordinator, apart from the verdict above.
print('MERGE CRITERION a, forced part (part 2 is judged by pairs.py):', 'met' if all(v for k, v in checks.items() if k.startswith(('fix', 'repeats are'))) else 'NOT MET')
sent = {k: t['oldapp', k] for k in ('missing', 'not exactly once at the app', 'across', 'gaps')}
print('MERGE CRITERION b, what the server sent and missing lines:', 'met' if not any(sent.values()) else 'NOT MET', sent)
print('MERGE CRITERION b, answers of the old app no worse than main (upper end at most 5 points):', 'met' if worse['oldapp'] <= 0.05 else 'NOT MET', f"{worse['oldapp']:+.1%}")
d = [v['oldapp'] - v['oldmain'] for v in every.values()]
if len(d) > 1:
    m, df = st.mean(d), len(d) - 1
    w = (1.644854 + (1.644854**3 + 1.644854) / (4 * df)) * st.stdev(d) / math.sqrt(len(d))
    print('MERGE CRITERION b, all repeats in 100 floods, oldapp less oldmain:', f"{100 * m:+.2f} ({100 * (m - w):+.2f} to {100 * (m + w):+.2f}), counts {t['oldapp', 'forcedold all']} and {t['oldmain', 'forcedold all']}:", 'met' if t['oldapp', 'forcedold all'] <= t['oldmain', 'forcedold all'] else 'NOT MET, clearly more' if m - w > 0 else 'HIGHER BUT NOT CLEAR: one larger run decides')
