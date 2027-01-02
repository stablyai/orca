"""Applies RULE.md to the raw files. Usage: judge.py <dir> [--json]"""
import glob, json, os, re, sys

LATE = {'main-late', 'publish', 'publish-main'}
CPU, WCHAR, LOOKS, STORED = 100, 1024, 8, 32768
# Written out again here on purpose, not read from the product: where an idle thread sleeps.
IDLE = re.compile(r'^_*(do_epoll_wait|ep_poll|epoll_wait|futex_\w+|do_nanosleep|hrtimer_nanosleep|common_nsleep|do_sys_poll|do_poll|do_select|poll_schedule_timeout|(anon_)?pipe_\w+|wait_for_partner|unix_stream_\w+|sk_wait_data|wait_woken|inet_csk_\w+|do_wait|kernel_wait4|(do_)?sys_pause|do_sigtimedwait|sigsuspend|eventfd_read)(\..*)?$')

def rows(path):
    try:
        with open(path) as f:
            return [json.loads(l) for l in f if l.endswith('\n')]
    except FileNotFoundError:
        return []

def finish(verdicts, args):
    """Ends the job red unless every planned case is there and passed. args: <rows> <rounds> <first>"""
    if not args:
        return
    names, rounds, first = args[0].split('+'), int(args[1]), int(args[2])
    planned = [f'{row}-{n}' for row in names for n in range(first, first + rounds)]
    short = [p for p in planned if not any(name == p or name.endswith('_' + p) for name in verdicts)]
    wrong = {n: v for n, v in verdicts.items() if v != 'PASS'}
    print('NOT JUDGED', short, 'NOT PASSED', wrong)
    raise SystemExit(1 if short or wrong or not verdicts else 0)

def window(raw, begin, end, server):
    """Increases per process between the last sample before `begin` and the last one before `end`."""
    last, out, looks, states, samples, odd, hit = {}, {}, set(), {}, 0, {}, set()
    for r in raw:
        if r['t'] > end:
            break
        if 'hits' in r:
            if r['t'] >= begin:
                for pid, _, state in r['hits']:
                    states[state] = states.get(state, 0) + 1
            continue
        if 'p' not in r:
            continue
        inside = r['t'] >= begin
        samples += inside
        for p in r['p']:
            who = p.get('role', 'other')
            key = (p['pid'], p['start'])
            io = p.get('io')
            now = {'cpu': p['cpu'], **({k: io[k] for k in ('wchar', 'write_bytes', 'rchar', 'read_bytes', 'syscr', 'syscw')} if io else {})}
            if inside:
                for _, state, _ in p['busy']:
                    states[state] = states.get(state, 0) + 1
                    hit.add(int((r['t'] - begin) // 5))
                for name in p.get('waits', {}):
                    # A running thread has no wait, so "0" counts only if nothing in the process ran.
                    if p['state'] != 'Z' and not IDLE.match(name) and not (name == '0' and p['busy']):
                        odd[name] = odd.get(name, 0) + 1
                        hit.add(int((r['t'] - begin) // 5))
                old = last.get(key, {k: 0 for k in now})
                sums = out.setdefault(who, {})
                for k, v in now.items():
                    up = max(0, v - old.get(k, 0))
                    sums[k] = sums.get(k, 0) + up
                    if who == 'server' and k == 'wchar' and up:
                        looks.add(int((r['t'] - begin) // 5))
            last[key] = now
    total = {k: sum(s.get(k, 0) for s in out.values()) for k in ('cpu', 'wchar', 'write_bytes', 'rchar', 'read_bytes')}
    return {'total': total, 'by': out, 'looks': len(looks), 'states': states, 'samples': samples, 'odd': odd, 'hit': len(hit)}

def reasons(w):
    t = w['total']
    return [name for name, hit in (('cpu', t['cpu'] >= CPU), ('write_bytes', t['write_bytes'] >= STORED), ('wchar', t['wchar'] >= WCHAR),
                                   ('looks', w['looks'] > LOOKS), ('D', w['states'].get('D', 0) > 0), ('R', w['states'].get('R', 0) > 0), ('wait', bool(w['odd']))) if hit]

def judge(directory):
    name = os.path.basename(directory)
    events, raw = rows(f'{directory}/events.jsonl'), rows(f'{directory}/raw.jsonl')
    kind = name.rsplit('-', 1)[0]
    pid = next((e['pid'] for e in events if e['kind'] == 'launch'), None)
    outcome = next((e for e in events if e['kind'] == 'outcome'), None)
    faults = [e['error'] for e in events if e['kind'] == 'fault']
    result = []
    for number, e in enumerate([e for e in events if e['kind'] == 'check'], 1):
        before, answer, end = e['before'], e['answer'], e['end']
        begin = answer.get('started', e['t'] * 1000) / 1000
        w = window(raw, begin, begin + answer.get('tookMs', 0) / 1000, pid)
        long = window(raw, begin, begin + 120, pid)
        # Thread states a moment before and after count too: a check that ends at its first look has no window.
        took = answer.get('tookMs', 0) / 1000
        near = window(raw, begin - 1, begin + took + 1, pid)
        said, why, bad = answer.get('answer'), reasons({**w, 'states': near['states'], 'odd': near['odd']}), []
        if said not in ('HUNG', 'OTHER'): bad.append('no answer: ' + str(answer.get('error'))[:120])
        if not answer.get('ssh2'): bad.append('not over ssh2')
        if not before['io_ok'] or (end['alive'] and not end['io_ok']): bad.append('counters unreadable')
        zombies = before.get('zombies_unreadable', 0)
        family = kind.split('-', 1)[0]
        if family in ('hang', 'fs'):
            if not end['alive'] or before['published'] or end.get('published'): bad.append('not a hang')
            if kind[5:] in LATE and not (before['daemon']['links'] and end.get('daemon', {}).get('links')): bad.append('daemon not connected')
            verdict = 'PASS' if said == 'HUNG' and answer['found']['pid'] == pid else 'FAIL'
        elif family == 'slow':
            if before['published'] or not end['alive'] or end.get('published'): bad.append('ended during the watch')
            if not outcome or not outcome['published']: bad.append('never proved to be working')
            if said == 'OTHER' and not why: bad.append('kept for an unknown reason')
            verdict = 'PASS' if said == 'OTHER' else 'FAIL'
        elif kind == 'healthy':
            if not before['published'] or not end['alive']: bad.append('not healthy')
            verdict = 'PASS' if said == 'OTHER' else 'FAIL'
        elif kind == 'unreadable':
            bad = []
            verdict = 'CANNOT-ANSWER' if not before['io_ok'] and said == 'OTHER' else 'FAIL'
        else:
            verdict = 'INFO'
        t = w['total']
        result.append({'case': kind, 'run': name, 'check': number, 'said': said, 'old': answer.get('old', {}).get('answer'), 'took': round(answer.get('tookMs', 0) / 1000),
                       'verdict': 'INVALID' if bad and verdict != 'INFO' else verdict, 'bad': bad, 'why': why, **t, 'looks': w['looks'], 'states': w['states'],
                       'by': w['by'], 'long': {**long['total'], 'looks': long['looks'], 'by': long['by'], 'samples': long['samples'], 'hit': long['hit'], 'odd': long['odd']}, 'links': before['daemon']['links'], 'main': before['main'].get('wchan'), 'age': before['age'], 'samples': w['samples']})
    return name, result, faults, [e for e in events if e['kind'] in ('outcome', 'bounded', 'leave', 'place', 'template', 'stopped', 'first', 'signed-in-first', 'client', 'client-later', 'terminals', 'printed', 'moved', 'kept')]

def judge_exit(name, notes):
    """One row per server that gave up, or that had to be kept through trouble."""
    for n in notes:
        if n['kind'] == 'kept':
            loaded = n.get('step') == 'publish' and n['how'] in ('starve', 'busy')
            # Under load it counts as tested only if the step really lasted longer than the 60 turns would in peace.
            bad = n['published_before'] or n['held'] < (60 if loaded else 85)
            good = n['published'] and n['alive'] and n['answers'] not in (None, '000')
            yield ('INVALID' if bad else 'PASS' if good else 'FAIL'), f"{n['how']}: held {n['held']} s, published after {n.get('published_after')} s, alive={n['alive']}, answers={n['answers']}"
    up = next((n for n in notes if n['kind'] == 'moved'), None)
    if not up:
        return
    client = next(n for n in notes if n['kind'] == 'client')
    first = next(n for n in notes if n['kind'] == 'first')['wakes'][0]
    runs, seen = [], up['seen']
    for a, b in zip(seen, seen[1:]):
        if a[2] and (not b[2] or b[1] != a[1]):
            runs.append({'pid': a[1], 'from': next(s[0] for s in seen if s[1] == a[1] and s[2]), 'to': b[0]})
    server = client.get('up') or {}
    health = server.get('health') or {}
    tries = client.get('tries', [])
    later = next((n for n in notes if n['kind'] == 'client-later'), {})
    held = terminals(up, notes, health)
    facts = {
        'how': up['how'], 'connect to working server (s)': client.get('total'), 'limit': up['limit'],
        'bun runs': [round(r['to'] - r['from'], 1) for r in runs],
        'lock held by each run': all(any(s[1] == r['pid'] and s[3] == r['pid'] for s in seen) for r in runs),
        'from last Bun end to it (s)': round(client.get('began', 0) / 1000 + (client.get('total') or 0) - runs[-1]['to'], 1) if runs else None,
        'tries': [[t['started'], t['ended'], t['state'], (re.search(r'U:[A-Z_:]+', t.get('detail') or '') or [''])[0]] for t in tries],
        'shown': [s['verification'] + (f"({s['reason']})" if s.get('reason') else '') for s in client.get('shown', [])],
        'shown 60 s later': [s['verification'] for s in later.get('shown', [])], 'signed-in answers': [a['ok'] or a.get('code') for a in client.get('answers', [])],
        'after closing': [s['verification'] for s in client.get('closing', [])],
        'cards down': [c for c in client.get('cards', []) if isinstance(c['card'], dict) and any(c['card'].get(k) for k in ('programMissing', 'hostWrites', 'notStarted'))],
        'node took the lock over': (health.get('previousUnexpectedExit') or {}).get('pid') == (runs[-1]['pid'] if runs else None),
        'logged': sum('did not publish' in l for l in up['log']),
        'moved': server.get('version') == up['goal'],
        # The line the rule had before: reported, no longer judged.
        'OLD RULE same daemon pid': bool(up['daemons_before']) and up['daemons_before'] == up['daemons_after'] and (health.get('terminalDaemon') or {}).get('pid') in up['daemons_before'],
        'terminals': held, 'daemon log': up['goal_log']}
    lost = [k for k, v in held.items() if v is False]
    good = client.get('total') is not None and client['total'] <= up['limit'] and facts['moved'] and not facts['cards down'] and not lost and all(
        s and s[-1] == 'verified' and not any(x.startswith('blocked') for x in s) for s in (facts['shown'], facts['shown 60 s later']))
    if up['how'] in ('plain', 'update'):
        good = good and not runs
    else:
        good = good and facts['lock held by each run'] and facts['node took the lock over']
        good = good and (len(runs) == 2 and all(55 <= s <= 95 for s in facts['bun runs']) and facts['logged'] >= 2 if up['how'] == 'exit' else len(runs) == 1)
    facts['lost'] = lost
    # Without a sign-in to the first server the later answers say nothing about the move.
    used = any(n['kind'] == 'signed-in-first' and n.get('ok') is True for n in notes)
    facts['signed in to the first server'] = used
    yield ('INVALID' if not used else 'PASS' if good else 'FAIL'), json.dumps(facts)

def plain_text(text):
    return re.sub(r'\x1b\[[0-9;?]*[A-Za-z]', '', text or '')

def terminals(up, notes, health):
    """Every line of the rule's "the terminals survive"; False means lost."""
    seen = next((n for n in notes if n['kind'] == 'terminals'), None)
    printed = next((n for n in notes if n['kind'] == 'printed'), None)
    if not seen or any('shots' not in seen[k] for k in ('soon', 'later', 'typed')):
        return {'read at all': False, 'error': str({k: seen[k].get('error') for k in ('soon', 'later', 'typed')} if seen else None)[:600]}
    daemon = (health.get('terminalDaemon') or {}).get('pid')
    times = {n: [(int(a), float(b)) for a, b in (l.split() for l in printed[n])] for n in ('fast', 'slow', 'screen')}
    changed = next((s[0] for s in up['seen'] if any(p not in up['daemons_before'] for p in s[4])), None)
    handed = bool(up['daemons_before']) and daemon not in up['daemons_before']
    out = {'same shells and programs': len(up['programs_before']) == 7 and up['programs_before'] == up['programs_after'],
           'handed over': 'yes' if handed else 'no', 'handover in the log': any('ive handover completed (4 sessions transferred cleanly' in l and 'failed' not in l for l in up['goal_log']) if handed else None,
           'one daemon, the reported one': up['daemons_after'] == [daemon],
           'held by it': all(sum(s['isAlive'] for s in seen[k]['sessions']) == 4 for k in ('soon', 'later'))}
    for name in ('fast', 'slow'):
        whole = True
        for when in ('soon', 'later', 'typed'):
            got = [int(x) for x in re.findall(r'N(\d{7})', plain_text(seen[when]['shots'][name]['snapshotAnsi']))]
            whole = whole and len(got) > 20 and got == list(range(got[0], got[0] + len(got)))
            if when == 'soon' and got and handed:
                began = dict(times[name])[got[0]]
                # Daemons are looked at twice a second, and the old one still ran at the look before.
                out[f'{name}: lines reach back before the change'] = changed is not None and began < changed - 1
        out[f'{name}: no line lost or doubled'] = whole
    last = {n: t[-1][1] for n, t in times.items()}
    out['longest pause (s)'] = {n: round(max(b[1] - a[1] for a, b in zip(t, t[1:])), 2) for n, t in times.items()}
    out['no pause over 3 s'] = max(out['longest pause (s)'].values()) <= 3
    out['still printing 60 s later'] = all(t >= seen['later']['at'] - 3 for t in last.values())
    idle = plain_text(seen['later']['shots']['idle']['snapshotAnsi'])
    out['old scrollback kept'] = re.findall(r'BEFORE-(\d+)', idle) == [str(i) for i in range(1, 201)]
    out['typed input reaches the shell'] = all('REACHED-42' in plain_text(seen['typed']['shots'][n]['snapshotAnsi']) for n in ('fast', 'slow', 'idle'))
    frames = [int(x) for k in ('soon', 'later') for x in re.findall(r'FRAME(\d{7})', plain_text(seen[k]['shots']['screen']['snapshotAnsi']))]
    out['full screen still drawn'] = len(frames) == 2 and frames[1] > frames[0] and all('FULL SCREEN' in seen[k]['shots']['screen']['snapshotAnsi'] for k in ('soon', 'later'))
    out['full screen gets the key'] = seen['typed']['keys'] == 'k\n'
    return out

if __name__ == '__main__':
    everything = [judge(d) for d in sorted(glob.glob(sys.argv[1] + '/*')) if os.path.isdir(d)]
    if '--json' in sys.argv:
        print(json.dumps([r for _, rs, _, _ in everything for r in rs]))
        raise SystemExit
    for name, result, faults, notes in everything:
        for r in result:
            by = ' '.join(f"{w}:{s.get('cpu')}/{s.get('wchar')}/{s.get('write_bytes')}" for w, s in r['by'].items())
            print(f"{r['verdict']:8} {r['run']:26} #{r['check']} said={r['said']} old={r['old']} {r['took']}s cpu={r['cpu']} wchar={r['wchar']} wbytes={r['write_bytes']} looks={r['looks']} "
                  f"rchar={r['rchar']} rbytes={r['read_bytes']} links={r['links']} main={r['main']} states={r['states']} why={r['why']} bad={r['bad']} [{by}] 120s={r['long']['cpu']}/{r['long']['wchar']}/{r['long']['write_bytes']} looks={r['long']['looks']} n={r['long']['samples']} hit={r['long']['hit']} odd={r['long']['odd']}")
        for verdict, text in judge_exit(name, notes):
            print(f'{verdict:8} {name:26} {text}')
        for note in [n for n in notes if n['kind'] not in ('terminals', 'printed')]:
            print('   ', name, json.dumps({k: v for k, v in note.items() if k != 't'})[:2600 if note['kind'] in ('client', 'moved') else 330])
        for fault in faults:
            print('    FAULT', name, fault[:400])
