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
        assert len(M) == 120, f'{len(M)} floods'
        assert len(n['ms']) + sum(b['froze'] for b in n['bad']) == 120, 'a flood has neither an end nor a verdict'
        gone = sum(not (m and m.get('ready') and all(k in m for k in ('setbacks', 'seenGap', 'seenBlank'))) for m in M)
        key = (d.split('/')[-2].rsplit('-', 1)[0], 'with' if d.endswith('new') else 'without')
        a, b = missing.get(key, (0, 0))
        missing[key] = (a + gone, b + 120)
        return
    s = notes(d, 'switch while the UI')
    x = s['notes']
    assert 'edit' in x and x.get('server') and 'ticks' in x, 'the switch step stopped early'
    # A dead program leaves its last number; the start value taken off zero means the file was read between two writes.
    if not s['ok']:
        odd.append(f"{'/'.join(d.split('/')[-2:])}: {'counter file read empty' if x['ticks'] < 0 else 'COUNTER STOPPED'}")
    if kind == 'switch':
        assert 'PORT open' in open(d + '/marks-host.txt', errors='replace').read() and 'Connected' in open(d + '/marks-page.json').read(), 'time marks missing'
        return
    n, more = notes(d, 'typing: ')['notes'], notes(d, 'more connects')['notes']
    assert len(n['sessions']) == 4 and n['keysHidden'] == 0 and all(len(k) == 60 and min(k) > 0 for k in n['sessions']), 'keys missing'
    assert len(more['edits']) == 5, 'connects missing'


bad = jobs = 0
odd = []
missing = {}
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
for (server, build), (a, b) in sorted(missing.items()):
    print(f'missing readings  {server} {build} the PRs: {a} of {b} so far; no verdict above 28 of 5760')
print(*odd, sep='\n')
empty = [x for x in odd if 'read empty' in x]
print(f"counter read empty: {sum('-new:' in x for x in empty)} with the PRs, {sum('-old:' in x for x in empty)} without, in {len({x.split('/')[0] for x in empty})} jobs")
print(f'{jobs} jobs, {bad} incomplete')
