# LAB ONLY. Applies CHECK.md with Study 2's own rows, limits and checks (gate2.py).
#   python3 -I check3.py <result.jsonl>... | --shape <file> | --self-test
import copy, importlib.util, math, os, random, statistics as st, sys

spec = importlib.util.spec_from_file_location('gate2', os.path.join(os.path.dirname(os.path.abspath(__file__)), 'gate2.py'))
g = importlib.util.module_from_spec(spec)
spec.loader.exec_module(g)
g.ARMS = ['nodeNew', 'bunNew', 'nodeOld', 'bunOld']
JOBS, ROUNDS, T = 12, 20, 2.201
ROWS = g.CONTROL + g.OTHER


def interval(a):
    m, h = st.mean(a), T * st.stdev(a) / math.sqrt(len(a))
    return m, m - h, m + h


def numbers(data, op, field, kind, unit):
    """Per job: Bun - Node for both commits, and how differently the two moved."""
    out = {'new': [], 'old': [], 'move': [], 'bun moved': [], 'node moved': []}
    level = {a: [] for a in g.ARMS}
    for d in data.values():
        R = [r[op] for r in d.values() if all('err' not in r[op][a] for a in g.ARMS)]
        if kind == 'p95':
            s = {a: g.p95([v for r in R for v in g.values(r[a], field)]) for a in g.ARMS}
            diff = lambda x, y: s[x] - s[y]
            move = (s['bunNew'] - s['bunOld']) - (s['nodeNew'] - s['nodeOld'])
        else:
            m = [{a: st.median(g.values(r[a], field)) for a in g.ARMS} for r in R]
            s = {a: st.median(x[a] for x in m) for a in g.ARMS}
            diff = lambda x, y: st.median(q[x] - q[y] for q in m)
            move = st.median((q['bunNew'] - q['bunOld']) - (q['nodeNew'] - q['nodeOld']) for q in m)
        pc = lambda v, base: 100 * v / s[base] if unit == '%' else v
        out['new'].append(pc(diff('bunNew', 'nodeNew'), 'nodeNew'))
        out['old'].append(pc(diff('bunOld', 'nodeOld'), 'nodeOld'))
        out['move'].append(pc(move, 'nodeOld'))
        out['bun moved'].append(pc(diff('bunNew', 'bunOld'), 'bunOld'))
        out['node moved'].append(pc(diff('nodeNew', 'nodeOld'), 'nodeOld'))
        for a in g.ARMS:
            level[a].append(s[a])
    return {a: st.mean(v) for a, v in level.items()}, out


def judge(rows, say=print):
    data, twice = g.index(rows)
    bad = g.problems(rows, data, twice, JOBS, ROUNDS)
    if bad:
        say(f'NO ANSWER: {len(bad)} problems')
        for b in bad[:20]:
            say('  ' + b)
        return 'no answer', [], []
    miss, moved = {'new': [], 'old': []}, []
    show = lambda t: f'{t[0]:+.2f} [{t[1]:+.2f}, {t[2]:+.2f}]'
    say(f"{'row':40}" + ''.join(f'{a:>9}' for a in g.ARMS) + f"  unit {'bunNew - nodeNew':34}{'bunOld - nodeOld':34}{'Bun moved':26}{'Node moved':26}moved differently")
    for name, op, field, kind, unit, limit, margin, floor in ROWS:
        level, n = numbers(data, op, field, kind, unit)
        cells = []
        for k, node in (('new', 'nodeNew'), ('old', 'nodeOld')):
            t = interval(n[k])
            most = max(margin, .10 * level[node]) if (kind, margin) == ('p95', 10) else margin
            good = t[2] + limit <= most and (floor is None or t[1] + limit <= floor)
            if not good:
                miss[k].append(name)
            cells.append(f"{show(t)} {'ok' if good else 'MISS'}")
        t = interval(n['move'])
        note = ''
        if t[1] > 0 or t[2] < 0:
            large = abs(t[0]) > (limit or (5 if unit == 'MB' else 1))
            note = f" {'Bun got worse' if t[0] > 0 else 'Bun got better'} than Node{', LARGE' if large else ''}"
            moved.append((name, large))
        say(f'{name:40}' + ''.join(f'{level[a]:9.1f}' for a in g.ARMS) + f'  {unit:4} ' + ''.join(f'{c:34}' for c in cells)
            + f"{show(interval(n['bun moved'])):26}{show(interval(n['node moved'])):26}{show(t)}{note}")
    for a in g.ARMS:
        answers, wrong = g.dialogs(rows, a)
        errors = sum('err' in r and r['v'] == a for r in rows)
        say(f'dialogs {a}: {answers}, wrong or early {wrong}; failed operations {errors}')
        if wrong or errors:
            miss['new' if a == 'bunNew' else 'old'].append(f'{a}: {wrong} wrong dialogs, {errors} failed operations')
    result = 'no answer' if miss['old'] else 'miss' if miss['new'] else 'pass'
    say({'pass': 'PASS: no clear slowdown since Study 2 (not a new proof)', 'miss': f"MISS, investigate: {', '.join(miss['new'])}",
         'no answer': f"NO ANSWER, the known pair missed: {', '.join(miss['old'])}"}[result])
    say('moved differently: ' + (', '.join(f"{n}{' (large)' if l else ''}" for n, l in moved) or 'nothing'))
    return result, miss['new'], moved


def self_test():
    names = dict(zip(['nodeA', 'nodeB', 'bun', 'bunkw'], ['nodeNew', 'nodeOld', 'bunNew', 'bunOld']))
    g.ARMS = list(names)
    base = g.made_up(JOBS, ROUNDS)
    g.ARMS = list(names.values())
    for r in base:
        r['v'] = names.get(r['v'], r['v'])

    def case(name, want, *changes):
        rows, lines = copy.deepcopy(base), []
        for op, server, field, add in changes:
            for r in rows:
                if r['op'] == op and r['v'] == server:
                    r[field] = add(r[field]) if callable(add) else [x + add for x in r[field]] if isinstance(r[field], list) else r[field] + add
        got = judge(rows, lines.append)
        assert got[0] == want, f'{name}: wanted {want}, got {got}\n' + '\n'.join(lines)
        print(f'ok  {name}: {got[0]}, large moves {[n for n, l in got[2] if l]}')
        return got

    assert not [n for n, l in case('nothing changed', 'pass')[2] if l]
    # Must miss: Bun was 2 ms faster and is now 3 ms slower than Node.
    got = case('bunNew 5 ms slower at typing', 'miss', ('typingFlood', 'bunNew', 'a', 5))
    assert got[1] == ['typing in flood p50', 'typing in flood p95'], got
    got = case('both new servers 5 ms slower at typing', 'pass', ('typingFlood', 'bunNew', 'a', 5), ('typingFlood', 'nodeNew', 'a', 5))
    assert 'typing in flood p50' not in [n for n, _ in got[2]], got
    got = case('Node gains 1 ms, Bun does not, and stays ahead', 'pass', ('typingFlood', 'nodeNew', 'a', -1))
    assert ('typing in flood p50', True) in got[2], got
    case('the known pair misses', 'no answer', ('typingFlood', 'bunOld', 'a', 5))
    case('one early answer from bunNew', 'miss', ('detect', 'bunNew', 'early', lambda _: [True, False]))
    got = case('bunNew uses 400 MB more', 'miss', *[(op, 'bunNew', 'priv', 400) for op in ('idle', 'after', 'peak')])
    assert len(got[1]) == 3, got
    lines = []
    assert judge([r for r in base if r['job'] != '3'], lines.append)[0] == 'no answer'
    print('ok  a job missing: no answer\nSELF-TEST PASSES')


if __name__ == '__main__':
    if sys.argv[1:] == ['--self-test']:
        self_test()
    elif sys.argv[1] == '--shape':
        sys.exit(0 if g.shape(g.read(sys.argv[2:])) else 1)
    else:
        judge(g.read(sys.argv[1:]))
