"""Is the data of the finished jobs complete? Prints no result: python3 -I complete.py <dir with paired-*, typing-*, switch-* jobs>"""
import glob, json, os, sys


def notes(d, word):
    r = [x for x in json.load(open(d + '/results.json'))['results'] if word in x['step']]
    assert len(r) == 1 and r[0]['notes'], f'no "{word}"'
    return r[0]


def session(kind, d):
    if kind == 'paired':
        n = notes(d, 'paired flood')['notes']
        M = n['meters']
        assert len(M) == 120 and len(n['ms']) + n.get('freezes', 0) == 120, f"{len(M)} floods"
        assert all('setbacks' in m and m['ready'] and 'seenGap' in m and 'seenBlank' in m for m in M), 'a meter is incomplete'
        assert isinstance(n['bad'], list)
        return
    s = notes(d, 'switch while the UI')
    assert s['ok'] and 'edit' in s['notes'], 'the switch step failed'
    if kind == 'switch':
        assert 'PORT open' in open(d + '/marks-host.txt', errors='replace').read() and 'Connected' in open(d + '/marks-page.json').read(), 'time marks missing'
        return
    n, more = notes(d, 'typing: ')['notes'], notes(d, 'more connects')['notes']
    assert len(n['sessions']) == 4 and n['keysHidden'] == 0 and all(len(k) == 60 and min(k) > 0 for k in n['sessions']), 'keys missing'
    assert len(more['edits']) == 5, 'connects missing'


bad = jobs = 0
for kind, per in (('paired', 4), ('typing', 24), ('switch', 52)):
    for j in sorted(glob.glob(f'{sys.argv[1]}/{kind}-*')):
        jobs += 1
        ds = sorted(glob.glob(j + '/[0-9]*-*'))
        faults = [] if len(ds) == per else [f'{len(ds)} sessions, not {per}']
        for d in ds:
            try:
                session(kind, d)
            except Exception as e:
                faults.append(f'{os.path.basename(d)}: {e!r}'[:200])
        bad += bool(faults)
        print('INCOMPLETE' if faults else 'complete  ', os.path.basename(j), f"repeated blocks {len(glob.glob(j + '/repeated-*'))}", *faults, sep='  ')
print(f'{jobs} jobs, {bad} incomplete')
