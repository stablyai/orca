"""Applies the part "The desktop's own retry" of RULE.md to the raw files. Usage: judge_retry.py <dir> [--json]"""
import glob, json, os, re, sys
from judge import finish, plain_text, rows, terminals

def one(events, kind):
    return next((e for e in events if e['kind'] == kind), None)

def ended(sent, done):
    """Whether `done` is the end of the command `sent`."""
    return sent['what'] == done['what'] and abs(sent['t'] - done['began']) < 0.02

def numbers(shot, name):
    return [int(x) for x in re.findall(r'N(\d{7})', plain_text(shot['shots'][name]['snapshotAnsi']))]

def two_looks(up, events, shells):
    """Lines across the daemon change from a look right after it. Returns what the case failed to show; puts losses and unproven stretches into `shells`."""
    between, again, seen, printed = (one(events, k) for k in ('between', 'again', 'terminals', 'printed'))
    if not between or 'shots' not in between['look']:
        for name in ('fast', 'slow'): shells.pop(f'{name}: lines reach back before the change', None)
        return ['no look right after the daemon changed']
    if not again or shells.get('read at all') is False: return []
    times = {n: {int(a): float(b) for a, b in (l.split() for l in printed[n])} for n in ('fast', 'slow')}
    changed = next((s[0] for s in up['seen'] if any(p not in up['daemons_before'] for p in s[4])), None)
    first, short = between['after']['daemons'], []
    if changed is None or len(first) != 1 or first[0][0] in up['daemons_before'] or between['before']['daemons'] != first: short.append('the look after the change did not read the new daemon alone')
    if len(first) == 1: shells['same daemon and programs from look to look'] = all(w['daemons'] == first and w['programs'] == up['programs_before'] for w in (between['after'], again['before'], again['after'])) and first[0][0] == up['daemons_after'][0]
    shells['held by it'] = shells['held by it'] and sum(s['isAlive'] for s in between['look']['sessions']) == 4
    shots, unseen = [between['look'], *(seen[k] for k in ('soon', 'later', 'typed'))], {}
    for name in ('fast', 'slow'):
        key, late = f'{name}: lines reach back before the change', shells.pop(f'{name}: lines reach back before the change', None)
        got = [numbers(shot, name) for shot in shots]
        shells[f'{name}: no line lost or doubled'] = shells[f'{name}: no line lost or doubled'] and got[0] == list(range(got[0][0], got[0][0] + len(got[0]))) if len(got[0]) > 20 else False
        if got[0] and changed is not None:
            if times[name][got[0][0]] < changed - 1: shells[key] = f'yes, by {round(changed - times[name][got[0][0]], 1)} s' + ('' if late else '; not in the later look')
            else: short.append(f'{name}: the look after the change came too late')
        last = 0
        for lines in got:
            if lines and lines[0] > last + 1:
                unseen.setdefault(name, []).append([last + 1, lines[0] - 1, round(times[name][lines[0]] - times[name][last + 1], 1)])
            last = max([last, *lines])
    shells['slow: every line from the first to the last look'] = 'slow' not in unseen
    # Printed by the program, but in no look: nothing shows what became of them on the screen.
    shells['UNPROVEN: fast lines in no look [from, to, s]'] = unseen.get('fast', [])
    return short

def checks(desktop):
    """Every run of the check that took more than its first look, with what it said."""
    return [{'from': e['began'], 'to': e['t'], 'said': e['said']} for e in desktop if e['kind'] == 'exec-done' and e['what'] == 'check' and e['t'] - e['began'] > 4]

def try_times(desktop):
    """Retries of the new path: the record read without the steps a redial does before it."""
    told = [e for e in desktop if e['kind'] == 'exec']
    return [e['t'] for before, e in zip([{}] + told, told)
            if "orcad-active.json'" in (e.get('head') or '') and not ('ldd' in (before.get('head') or '') and e['t'] - before['t'] < 1)]

def tries(desktop, begin, end):
    return sum(begin <= t <= end for t in try_times(desktop))

def spoiled(spin, check, raw):
    """Did this check end because of that one thread? Everything else in the server must have been quiet."""
    near = [h for r in raw if 'hits' in r and check['from'] <= r['t'] <= check['to'] + 0.3 for h in r['hits']]
    near += [[p['pid'], tid, state] for r in raw if 'p' in r and check['from'] <= r['t'] <= check['to'] + 0.3 for p in r['p'] for tid, state, _ in p['busy']]
    cpu = [sum(p['cpu'] for p in r['p']) for r in raw if 'p' in r and check['from'] - 1.5 <= r['t'] <= check['to'] + 0.1]
    return {'said OTHER': check['said'] == 'OTHER', 'ended inside the spin': spin['began'] < check['to'] < spin['ended'] + 0.6,
            'the thread was seen running': any(t == spin['tid'] and s == 'R' for _, t, s in near), 'no other thread was': all(t == spin['tid'] for _, t, _ in near),
            'under 100 ticks of CPU': bool(cpu) and cpu[-1] - cpu[0] < 100}

def judge(directory):
    name = os.path.basename(directory)
    events, raw = rows(f'{directory}/events.jsonl'), rows(f'{directory}/raw.jsonl')
    desks = {os.path.basename(p)[8:-6]: rows(p) for p in sorted(glob.glob(f'{directory}/desktop-*.jsonl'))}
    # It only starts the server and is closed at once.
    desks.pop('starter', None)
    kind = name.rsplit('-', 1)[0]
    bad = ['fault: ' + e['error'][:200] for e in events if e['kind'] == 'fault'] + [f"desktop fault: {e['text'][:200]}" for d in desks.values() for e in d if e['kind'] == 'fault']
    used = one(events, 'signed-in-first')
    if not used or used.get('ok') is not True: bad.append('never signed in to the first server')
    servers = (one(events, 'servers') or {}).get('all', [])
    facts = {'ssh connections': {k: sum(e['kind'] == 'ssh-connect' for e in d) for k, d in desks.items()}, 'unhandled': [e['text'][:160] for d in desks.values() for e in d if e['kind'] == 'unhandled']}
    demands = {'one SSH connection per desktop': all(n == 1 for n in facts['ssh connections'].values()),
               'never blocked': not any(e['kind'] == 'status' and e['verification'] == 'blocked' for d in desks.values() for e in d)}
    up = one(events, 'moved')
    asked = [e['t'] for d in desks.values() for e in d if e['kind'] in ('request', 'connect', 'click')]
    if kind.split('_')[0] in ('before', 'new', 'two', 'reused', 'pace', 'late'):
        if not up:
            return name, 'INVALID', {**facts, 'bad': bad + ['ended early']}
        when, misses, back, second = up['when'], up['misses'], one(events, 'recovered'), one(events, 'second')
        spins = [e for e in events if e['kind'] == 'spun']
        every = sorted((c for d in desks.values() for c in checks(d)), key=lambda c: c['from'])
        facts['checks'] = [[round(c['from'] - second['began'], 1), round(c['to'] - c['from'], 1), c['said']] for c in every]
        facts['time'] = {k: round(t - back['began'], 1) for k, t in back['at'].items()}
        if second['what'] != 'bun': bad.append('the second server was no Bun server')
        if len(spins) != misses or len(every) < misses: bad.append(f'{len(spins)} spoiled looks, {misses} wanted')
        facts['misses'] = [spoiled(s, c, raw) for s, c in zip(spins, every)]
        if any(not all(f.values()) for f in facts['misses']): bad.append('a miss without its proof')
        rest = every[misses:]
        natural = [c for c in rest[:next((i for i, c in enumerate(rest) if c['said'].startswith('HUNG')), len(rest))]]
        facts['misses nobody made'] = len(natural)
        limit = up['limit'] + 75 * len(natural)
        facts['limit'] = limit
        hung = f"HUNG {second['pid']} "
        bun, node = [s for s in servers if s[0] == 'bun'], [s for s in servers if s[0] == 'node']
        gaveup = up['how'] == 'gaveup'
        takers = [e for d in desks.values() for e in d if e['kind'] == 'console' and ('gave up its start' if gaveup else 'hung in its start') + '; running the Node server' in e['text']]
        facts |= {'node starts': len(node), 'stops told by the new path': len(takers), 'from that to the Node start': round(node[0][2] - takers[0]['t'], 1) if node and takers else None}
        before_back = [t for t in asked if second['began'] + 0.01 < t < max(back['at'].values(), default=1e12)]
        held = terminals(up, events, up['health'] or {})
        facts['terminals'] = {k: v for k, v in held.items() if v is not True}
        answers = one(events, 'answers')
        gone = next((s[0] for s in up['seen'] if s[2] is False or s[1] != second['pid']), None) if up['seen'] else None
        demands |= {'every desktop back in time': back['all'] and set(back['at']) == {'node', *desks} and all(t <= limit for t in facts['time'].values()),
                    'found hung by the check': any(c['said'].startswith(hung) for c in every), 'no other process called hung': all(c['said'] == 'OTHER' or c['said'].startswith(hung) for c in every),
                    'nothing stopped before that': gone is not None and any(c['said'].startswith(hung) and c['to'] <= gone + 0.6 for c in every),
                    'only the first and the hung Bun server': len(bun) == 2, 'one Node server at the end': len(node) >= 1 and [s[1] for s in node if s[3]] == [(up['health'] or {}).get('pid')],
                    'at most one repeated Node start': len(node) <= 2, 'never two servers at once': all(len(s[5]) <= 1 for s in up['seen']),
                    'nobody asked': not before_back, 'signed in': all(a and a['ok'] for a in answers['answers'].values()) and all(answers['up'].values()),
                    'terminals survive': not any(v is False for v in held.values())}
        if gaveup:
            # Nothing to find hung and nothing to stop: the server must have ended by itself and said so.
            for needless in ('found hung by the check', 'nothing stopped before that'):
                del demands[needless]
            demands['never called hung'] = not any(c['said'].startswith('HUNG') for c in every)
            demands['it ended itself'] = gone is not None and 55 <= gone - second['began'] <= 95 and not any(e['kind'] == 'exec' and e['what'] == 'kill' for d in desks.values() for e in d)
        if kind == 'reused':
            took, after = one(events, 'reused'), one(events, 'reused-after')
            if not took or took['pid'] != second['pid'] or not took['lock_same']: bad.append('the number was not reused')
            else:
                let_go = takers[0]['t'] if takers else None
                facts |= {'gap': took['gap'], 'taken at': round(took['at'] - second['began'], 1), 'lock age when let go': round(let_go - took['refreshed'], 1) if let_go else None}
                if took['gap'] < 3: bad.append('the number was taken less than 3 s after the last refresh')
                if let_go and let_go < took['at']: bad.append('the desktop had acted before the number was taken')
                elif let_go: demands['lock 5 minutes old when let go'] = let_go - took['refreshed'] >= 300
            demands['the other process untouched'] = bool(after and after['alive'])
        if kind.startswith('late'):
            facts['lock taken over'] = [[round(e['t'] - second['began'], 1), e['what']] for e in desks['a'] if e['kind'] == 'exec' and e['what'].startswith('fence-')]
            idle = one(events, 'idle')
            facts['tries after the start'] = [round(t - second['began'], 1) for t in try_times(desks['a']) if second['began'] < t < back['at'].get('a', 1e12)]
            demands['lock taken over from the closed desktop'] = any(w == 'fence-taken-over' for _, w in facts['lock taken over'])
            demands['no start'] = idle['started_since'] == 0
            if second['began'] - idle['began'] < 600: bad.append('started too early')
            if kind == 'late_before':
                first, *more = facts['tries after the start'] + [1e9, 1e9]
                if not first < 180: bad.append('the first try came too late to show the reset')
                demands['fast pace after another process'] = more[0] - first < 75
        if kind == 'pace':
            idle = one(events, 'idle')
            facts['tries'] = [tries(desks['a'], idle['began'] + a, idle['began'] + b) for a, b in ((0, 600), (600, 1260))]
            if facts['tries'][0] < 8: bad.append('the new path hardly ran')
            demands |= {'no start': idle['started_since'] == 0, 'slower after ten minutes': 1 <= facts['tries'][1] <= 4}
        if when == 'before': demands['one stop, by one desktop'] = len(takers) == 1
    elif kind.startswith('fence'):
        kept, back = one(events, 'fence'), one(events, 'back')
        if not kept or not kept['seen'] or not (back or kept['how'] == 'journal'):
            return name, 'INVALID', {**facts, 'bad': bad + ['ended early']}
        first, a = kept['seen'][0], desks['a']
        owner = first[1]
        end = next((s[0] for s in kept['seen'] if s[1] != owner), kept['until'])
        inside = [e for e in a if kept['began'] <= e['t'] <= end]
        asked_for = [e['t'] for e in inside if e['kind'] == 'exec' and e['what'] == 'fence-asked']
        taken = [e['t'] for e in inside if e['kind'] == 'exec' and e['what'] == 'fence-taken-over']
        every = checks(a)
        facts |= {'held for': round(end - kept['began'], 1), 'asked': len(asked_for), 'changes': len(kept['seen']) - 1, 'checks': [[round(c['from'] - kept['began'], 1), c['said']] for c in every]}
        if not owner: bad.append('no lock to begin with')
        if kept['how'] == 'journal':
            if not first[4]: bad.append('no journal')
            if first[2]: bad.append('the holder was still there')
            demands |= {'everything as it was': all(s[1] == owner and s[4:] == first[4:] for s in kept['seen']) and not taken}
        else:
            if kept['how'] in ('open', 'aged'):
                gone = [l for t, _, l in kept['sshd'] if t <= kept['until'] and re.search(r'Timeout|closed|Disconnect|reset|error', l, re.I)]
                facts |= {'lock age at the end': kept['lock_age'], 'asked past 20 minutes': sum(t - kept['began'] + (1500 if kept['how'] == 'aged' else 0) > 1200 for t in asked_for), 'ssh log': [l for _, _, l in kept['sshd']][:4]}
                if not any('Accepted' in l for _, _, l in kept['sshd']): bad.append('the ssh log does not name the connection')
                if gone: bad.append({'the connection did not stay open': gone})
                if kept['lock_age'] < 1200 or not facts['asked past 20 minutes']: bad.append('nobody asked once the lock was 20 minutes old')
            if first[3] != 'held' or any(not s[2] for s in kept['seen'] if s[0] < end): bad.append('the holder was not there all the time')
            if not asked_for: bad.append('nobody asked for the lock')
            up = one(events, 'moved')
            if not up:
                return name, 'INVALID', {**facts, 'bad': bad + ['ended early']}
            held = terminals(up, events, up['health'] or {})
            facts |= {'back after the lock was free': back['took'], 'terminals': {k: v for k, v in held.items() if v is not True}}
            demands |= {'lock never taken from a living desktop': not taken and (kept['how'] == 'slow' or end == kept['until']), 'server kept while the lock was held': all(s[6] for s in kept['seen'] if s[0] < end),
                        'back in time': back['ok'] and back['took'] <= kept['limit'] and bool(back['answer'] and back['answer']['ok']),
                        'terminals survive': not any(v is False for v in held.values())}
    elif kind.startswith('sleep'):
        sleep, waking, woken, up, back = (one(events, k) for k in ('asleep', 'waking', 'woken', 'moved', 'back'))
        if not sleep or not waking or not woken or not up:
            return name, 'INVALID', {**facts, 'bad': bad + ['ended early']}
        other = rows(f'{directory}/desktop-starter.jsonl')
        after = [e for e in other if e['t'] >= waking['at'] - 0.5]
        dropped = [l for t, _, l in waking['sshd'] if re.search(r'Timeout|closed|Disconnect|reset', l, re.I)]
        owners = [f[1] for f in woken['fence'] if f[0] < waking['at']]
        acts = [e for e in after if e['kind'] == 'exec' and e['what'] in ('start', 'kill')]
        done = [e for e in after if e['kind'] == 'exec-done']
        held = next((e for e in after if e['kind'] in ('exec-done', 'exec-failed') and e.get('held')), None)
        alive = lambda servers: [s[:2] for s in servers if s[3]]
        shells = terminals(up, events, up['health'] or {})
        facts |= {'paused at': (one(other, 'paused-at') or {}).get('head', '')[:80], 'ssh log': dropped[:3], 'lock hands': len(set(owners) - {None}), 'the command it was about to send': held and {k: held.get(k) for k in ('kind', 'what', 'lost', 'text')},
                  'afterwards': [[round(e['t'] - waking['at'], 1), e['kind'], e.get('what') or e.get('status') or e.get('verification'), e.get('lost'), (e.get('text') or '')[:110]] for e in after if e['kind'] in ('exec-failed', 'console', 'ssh', 'ssh-connect', 'status') or e.get('lost')][:14],
                  'changed on the host': woken['changed'], 'servers': woken['servers'], 'terminals': {k: v for k, v in shells.items() if v is not True}}
        if sleep['state'] != 'T' or not sleep['holder_alive'] or sleep['marked'] != 'held' or sleep['started_since'] != (1 if sleep['point'] == 'wait' else 0): bad.append({'not asleep at that point': sleep})
        if not any(e['kind'] == 'resumed' for e in after): bad.append('it never went on')
        if (sleep['cause'] == 'drop') != bool(dropped): bad.append('the ssh log does not fit')
        if not any(o not in (None, sleep['token']) for o in owners) or sleep['token'] in owners[-1:]: bad.append('the lock never changed hands')
        if not waking['back'] or len(alive(waking['servers'])) != 1: bad.append('the other desktop was not served')
        if sleep['cause'] == 'holder' and not held: bad.append('its next command never ended')
        demands |= {'started and stopped nothing': all(any(ended(e, x) and x.get('lost') for x in done) or sleep['cause'] == 'drop' and not any(ended(e, x) and x.get('said') for x in done) for e in acts) and len(woken['servers']) == len(waking['servers']),
                    'wrote nothing': not woken['changed'], 'the same one server': len(alive(woken['servers'])) == 1 and alive(woken['servers']) == alive(waking['servers']),
                    'never two servers at once': all(len(s[5]) <= 1 for s in up['seen']), 'terminals survive': not any(v is False for v in shells.values()), 'the other desktop still served': bool(back['answer'] and back['answer']['ok'])}
        if sleep['cause'] == 'holder': demands['its next command was refused on the host'] = bool(held and held.get('lost'))
    elif kind.split('_')[0] in ('repair', 'main', 'publish', 'finish'):
        sleep, waking, woken, up, back = (one(events, k) for k in ('asleep', 'waking', 'woken', 'moved', 'back'))
        if not sleep or not waking or not woken or not up:
            return name, 'INVALID', {**facts, 'bad': bad + ['ended early']}
        other = rows(f'{directory}/desktop-starter.jsonl')
        after = [e for e in other if e['t'] >= waking['at'] - 0.5]
        owners = [f[1] for f in woken['fence'] if f[0] < waking['at']]
        alive = lambda servers: [s[:2] for s in servers if s[3]]
        shells = terminals(up, events, up['health'] or {})
        if kind.startswith(('publish', 'finish')): bad += two_looks(up, events, shells)
        refused = next((e for e in after if e['kind'] == 'exec-done' and e.get('lost')), None)
        facts |= {'paused at': (one(other, 'paused-at') or {}).get('head', '')[:80], 'lock hands': len(set(owners) - {None}), 'refused on the host': refused and refused['what'], 'its answer': woken.get('answer'),
                  'changed': [len(woken['changed']), woken['changed'][:6]], 'servers': woken['servers'], 'terminals': {k: v for k, v in shells.items() if v is not True}}
        if sleep['state'] != 'T' or not sleep['holder_alive'] or sleep['marked'] != 'held': bad.append({'not asleep with the lock': sleep})
        if not kind.startswith('finish') and not any(e['kind'] == 'resumed' for e in after): bad.append('it never went on')
        if not any(o not in (None, sleep['token']) for o in owners) or sleep['token'] in owners[-1:]: bad.append('the lock never changed hands')
        if not waking['back'] or len(alive(waking['servers'])) != 1: bad.append('the other desktop was not served')
        demands |= {'the same one server': len(alive(woken['servers'])) == 1 and alive(woken['servers']) == alive(waking['servers']) and len(woken['servers']) == len(waking['servers']),
                    'never two servers at once': all(len(s[5]) <= 1 for s in up['seen']), 'terminals survive': not any(v is False for v in shells.values()), 'the other desktop still served': bool(back['answer'] and back['answer']['ok'])}
        if kind.startswith(('publish', 'finish')):
            state, left = waking['state'], one(events, 'left') or {}
            facts |= {'left behind': left, 'after': state, 'tried': [[e['action'], e['outcome'], e['active'] == waking['wanted'], e['journal']] for e in events if e['kind'] == 'tried']}
            if not left.get('journal') or left.get('active') == waking['wanted'] or left.get('recorded_runs'): bad.append('the update was not left unfinished')
            demands['one version: recorded, running, nothing left over'] = state['active'] == waking['wanted'] and not state['journal'] and not state['lock'] and [p for _, p in state['running']] == [state['recorded_runs']]
            if kind == 'finish_running': demands['the same one server'] &= len(woken['servers']) == 2
        if kind.startswith('finish'):
            demands['wrote nothing'] = not woken['changed']
        elif kind.startswith('publish'):
            dropped = [l for t, _, l in waking['sshd'] if re.search(r'Timeout|closed|Disconnect|reset', l, re.I)]
            facts |= {'ssh log': dropped[:3], 'record': [waking['active'], woken['active']]}
            if (sleep['cause'] == 'drop') != bool(dropped): bad.append('the ssh log does not fit')
            if len(sleep['running']) != 1: bad.append('the new server was not running yet')
            demands |= {'wrote nothing': not woken['changed']}
            if sleep['cause'] == 'holder': demands['its next command was refused on the host'] = bool(refused)
        else:
            facts |= {'exe': [waking['exe'], woken['exe']], 'state changed': woken['state_changed'], 'stages left': woken['stages_left']}
            if not woken['answer']: bad.append('the first desktop never answered')
            if kind.startswith('main'):
                # Before the fix: the case shows the fault, or it shows nothing.
                demands['FAULT SHOWN: files changed under the running server'] = bool(woken['changed'])
            else:
                answer = woken['answer'] or {}
                demands |= {'wrote nothing': not woken['changed'] and not woken['state_changed'] and not woken['stages_left'] and not woken['install_lock'], 'its next command was refused on the host': bool(refused),
                            'told as taken over': answer.get('name') == 'OrcadFenceLostError' and answer.get('startFailure') is False and 'took over' in answer.get('text', '')}
    elif kind.startswith(('broken', 'refused')):
        end, back = one(events, 'given-up'), one(events, 'back')
        if not end or not back:
            return name, 'INVALID', {**facts, 'bad': bad + ['ended early']}
        node = [s for s in end['servers'] if s[0] == 'node']
        facts |= {'starts sent': [round(t - end['began'], 1) for t in end['sent']], 'node starts': [round(s[2] - end['began'], 1) for s in node], 'watched': end['watched'], 'tries': end['tries'], 'said': end['said']}
        if end['tries'] < 8: bad.append('the new path hardly ran')
        if end['how'] == 'refused' and node: bad.append('the host did not refuse')
        if end['how'] == 'broken' and len(node) != len(end['sent']): bad.append('the host refused a start')
        demands |= {'at most three starts': 1 <= len(end['sent']) <= 3 and len(node) <= 3, 'no start': end['later'] == 0 and end['sent_later'] == 0, 'Connect still starts it': back['ok'] and bool(back['answer'] and back['answer']['ok'])}
    elif kind.startswith('handover'):
        up, quiet = one(events, 'handover'), one(events, 'quiet')
        scene = up or quiet
        if not scene or up and not one(events, 'moved'):
            return name, 'INVALID', {**facts, 'bad': bad + ['ended early']}
        how, freed, more = scene['how'], scene['freed'], scene['more']
        facts |= {'stops': [[d, p, round(t - freed, 2), 'on Node' if node else 'on Bun', 'locked' if lock else 'free'] for d, p, t, node, lock in scene['stops']], 'more': more,
                  'server starts after it': [[s[0], round(s[2] - freed, 1)] for s in servers if s[2] > freed]}
        where = [(p, node, lock) for _, p, _, node, lock in scene['stops']]
        if where != {'overlap': [('take', False, False), ('take', False, False), ('moved', True, False), ('lock', True, True)]}.get(how, [('moved', True, False)]): bad.append('not stopped where it should be')
        if how in ('overlap', 'busy') and not more['asked']: bad.append('nobody asked while the lock was held')
        if how == 'busy' and not more['held'].get('held'): bad.append('the lock was not held')
        if quiet:
            facts |= {'tries': quiet['tries'], 'watched': quiet['watched']}
            if quiet['watched'] < 300 or quiet['tries'] < 3 and how == 'idle': bad.append('not watched long enough')
            if [s for s in quiet['before'] if s[3]]: bad.append('a server still ran')
            demands |= {'no start': len(quiet['after']) == len(quiet['before']) and not any(s[3] for s in quiet['after']), 'never two servers at once': all(len(s[5]) <= 1 for s in quiet['seen'])}
            if how == 'stop':
                demands['Stop answered as stopped'] = bool(more['clicks'][-1]) and more['clicks'][-1].get('outcome') == 'unlinked'
                demands['the record names no server'] = quiet['active'] is None
        else:
            end, answers = one(events, 'moved'), one(events, 'answers')
            shells = terminals(end, events, end['health'] or {})
            left = more.get('left') or list(desks)
            node = [s for s in servers if s[0] == 'node']
            facts |= {'time': {k: round(t - freed, 1) for k, t in up['at'].items()}, 'terminals': {k: v for k, v in shells.items() if v is not True},
                      'said': [[round(e['t'] - freed, 1), k, e['text'][:110]] for k, d in desks.items() for e in d if e['kind'] == 'console' and 'Node server' in e['text']]}
            demands |= {'every desktop left is back in time': up['all'] and set(up['at']) == {'node', *left} and all(t <= up['limit'] for t in facts['time'].values()),
                        'one Node server at the end': [s[1] for s in node if s[3]] == [(end['health'] or {}).get('pid')] and sum(bool(s[3]) for s in servers) == 1, 'at most one repeated Node start': len(node) <= 2,
                        'never two servers at once': all(len(s[5]) <= 1 for s in end['seen']), 'nobody asked': not [t for t in asked if scene['stops'][0][2] < t < max(up['at'].values(), default=freed + up['limit'])],
                        'signed in': all(x and x['ok'] for x in answers['answers'].values()) and all(answers['up'].values()), 'terminals survive': not any(v is False for v in shells.values())}
    elif kind.startswith('stopped'):
        down = one(events, 'still-down')
        if not down or down['watched'] < 600 and not down['started_since']:
            return name, 'INVALID', {**facts, 'bad': bad + ['not watched for ten minutes']}
        d = desks['a']
        told = [e for e in d if e['kind'] == 'exec' and e['t'] >= down['began']]
        facts |= {'watched': down['watched'], 'tries': tries(d, down['began'], down['began'] + 600), 'commands per minute': [sum(down['began'] + 60 * m <= e['t'] < down['began'] + 60 * (m + 1) for e in told) for m in range(10)]}
        if facts['tries'] < 8: bad.append('the new path hardly ran')
        killed = one(events, 'killed')
        if killed and not (killed['lock'] and killed['line']): bad.append('the lock or the old line was missing')
        if any(t >= down['began'] for t in asked): bad.append('somebody asked')
        demands |= {'no start': down['started_since'] == 0 and not down['alive'] and not any(e['what'] == 'start' for e in told)}
    elif kind == 'gap':
        clicks = [e for e in events if e['kind'] in ('stop-in-gap', 'stop-again')]
        if not clicks or not clicks[0]['done']:
            return name, 'INVALID', {**facts, 'bad': bad + ['no answer to Stop']}
        facts['clicks'] = [{'outcome': c['done']['outcome'], 'code': c['done'].get('code'), 'took': round(c['done']['t'] - c['at'], 1), 'servers before': len(c['before']), 'after': len(c['after']), 'alive': [s[:2] for s in c['after'] if s[3]], 'active': c['active']} for c in clicks]
        if [s for s in clicks[0]['before'] if s[3]] or len(clicks[0]['before']) != 2: bad.append('not in the gap')
        def fits(c):
            alive = [s for s in c['after'] if s[3]]
            return not alive and c['active'] is None and not any(s[2] > c['done']['t'] for s in c['after']) if c['done']['outcome'] == 'unlinked' else len(alive) == 1 and alive[0][0] == 'node' and c['ready']
        demands |= {'the host is as the answer says': all(fits(c) for c in clicks), 'a Stop succeeds in the end': clicks[-1]['done']['outcome'] == 'unlinked',
                    'the server came back at most once': len(clicks[-1]['after']) <= 3}
    elif kind == 'moved':
        moved = one(events, 'record-moved')
        if not moved:
            return name, 'INVALID', {**facts, 'bad': bad}
        after = [round(t - moved['at'], 1) for t in moved['tried'] if t > moved['at']]
        facts['tries after the change'] = after
        gaps = [b - a for a, b in zip(after, after[1:])]
        demands |= {'no start': moved['started_since'] == 0 and not moved['alive'], 'fast pace after another version': len(gaps) >= 2 and all(g < 75 for g in gaps[:2])}
    elif kind == 'lost':
        kept = one(events, 'kept')
        if not kept:
            return name, 'INVALID', {**facts, 'bad': bad}
        facts |= {'held': kept['held'], 'tries': tries(desks['a'], kept['began'], kept['began'] + kept['held']), 'checks': checks(desks['a'])}
        if kept['held'] < 470 and kept['same']: bad.append('too short')
        if facts['tries'] < 6: bad.append('the new path hardly ran')
        demands |= {'same server all the time': kept['same'] and kept['servers'] == 1, 'connected again': kept['back'] and bool(kept['answer'] and kept['answer']['ok'])}
    elif kind.startswith('slow'):
        slow = one(events, 'slow')
        if not slow:
            return name, 'INVALID', {**facts, 'bad': bad}
        every = checks(desks['a'])
        facts |= {'slow for': slow['slow_for'], 'checks': [[round(c['to'] - c['from'], 1), c['said']] for c in every], 'answers': [e['said'] for e in desks['a'] if e['kind'] == 'exec-done' and e['what'] == 'check']}
        if slow['same'] and slow['slow_for'] < 305: bad.append('not slow for the minimum age and one whole check')
        if not facts['answers']: bad.append('never checked')
        demands |= {'same server, now published': slow['same'] and slow['alive'] and slow['published'], 'only two starts': slow['servers'] == 2, 'never called hung': not any(a.startswith('HUNG') for a in facts['answers']),
                    'connected again': slow['up'] and bool(slow['answer'] and slow['answer']['ok'])}
    lost = [k for k, v in demands.items() if not v]
    # These count against the change even when the case itself went wrong.
    worst = {'no other process called hung', 'nothing stopped before that', 'never two servers at once', 'at most three starts', 'one stop, by one desktop', 'terminals survive', 'no start', 'the other process untouched',
             'same server all the time', 'same server, now published', 'never called hung', 'the host is as the answer says', 'everything as it was', 'lock never taken from a living desktop', 'server kept while the lock was held', 'started and stopped nothing', 'wrote nothing', 'the same one server', 'its next command was refused on the host'}
    return name, 'FAIL' if lost and not bad or worst & set(lost) else 'INVALID' if bad else 'PASS', {**facts, 'not met': lost, 'bad': bad}

if __name__ == '__main__':
    everything = [judge(d) for d in sorted(glob.glob(sys.argv[1] + '/*')) if os.path.isdir(d)]
    if '--json' in sys.argv:
        print(json.dumps(everything))
        raise SystemExit
    for name, verdict, facts in everything:
        print(f'{verdict:8} {name:28} {json.dumps(facts)}')
    finish({name: verdict for name, verdict, _ in everything}, sys.argv[2:])
