"""Reads the server's own picture log: python3 -I count.py <dir with *-old / *-new sessions>."""
import bisect, collections, glob, json, os, sys
for f in sorted(glob.glob(sys.argv[1] + '/**/pictures.json', recursive=True)):
    log = json.load(open(f))
    n = [x for x in json.load(open(os.path.dirname(f) + '/results.json'))['results'] if 'paired flood' in x['step']][0]['notes']
    kind = lambda e: 'refused' if e[4] else 'pushed' if e[2] == 'ack-pending-overflow' else 'answer' if e[3] is not None else f'other:{e[2]}'
    c = collections.Counter(map(kind, log))
    pics = [e for e in log if not e[4]]
    same = collections.Counter()
    gaps, last, seen = [], {}, {}
    for e in pics:
        p = last.get(e[1])
        if p and p[5] == e[5] and e[5] is not None:
            same[f'{kind(p)}>{kind(e)}'] += 1
            gaps.append(e[0] - p[0])
        if p and e[5] is not None and p[5] is not None and e[5] < p[5]:
            same['BACK'] += 1
        last[e[1]] = e
    near = sum(b[0] - a[0] < 50 and a[1] == b[1] and a[5] != b[5] for a, b in zip(pics, pics[1:]))
    m = n['meters']
    st = n['starts']
    per = collections.Counter(bisect.bisect_right(st, e[0]) for e in pics)
    print(f.split('/')[-2], 'sent', len(pics), dict(c), '| same position', sum(same.values()), dict(same), 'gap ms', sorted(gaps)[len(gaps) // 2] if gaps else None, max(gaps, default=None), '| <50ms apart, new position', near, '| history owed', sum(bool(e[6]) for e in pics), '| app: pushed', sum(x['pushed'] for x in m), 'asked', sum(x['asked'] for x in m), 'images', sum(x['images'] for x in m), '| streams', len(last), 'before first flood', per[0])
    # e[6] is read before the picture goes out, so whether a push carried the scrollback shows in the next entry's flag.
    r, wasted = collections.Counter(), []
    prev = {}
    for i, e in enumerate(log):
        if e[4]:
            continue
        p = prev.get(e[1])
        prev[e[1]] = e
        if kind(e) != 'pushed':
            r['answer or other'] += 1
            continue
        nxt = next((x for x in log[i + 1:] if x[1] == e[1]), None)
        full = None if nxt is None else not nxt[6]
        if not p or p[5] != e[5]:
            r['push, new position'] += 1
        elif full is None:
            r['push, same position, last entry'] += 1
        elif full and e[6]:
            r['push, same position, adds the owed scrollback'] += 1
        else:
            r['push, same position, ADDS NOTHING'] += 1
            wasted.append((i, kind(p), p[6], e[6], full, e[0] - p[0]))
    print('   ', dict(r), 'wasted', wasted[:12])
