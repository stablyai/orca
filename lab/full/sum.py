"""LAB ONLY. sum.py <file>: the table of RULE.md, part 1."""
import collections, json, statistics as st, sys
D = collections.defaultdict(list)
for l in open(sys.argv[1]): r = json.loads(l); D[r['case']].append(r)
for c, a in D.items():
    ok = [r for r in a if 'err' not in r]; ig = [r for r in ok if r['promptMs'] is None]; live = [r for r in ok if r['flood'] > 0]
    print(f"{c}: {len(a)} presses, errors {len(a) - len(ok)}, flood live {len(live)}, foreground is not the shell {sum(r['group'] != r['shell'] for r in ok)}, "
          f"found the queue in use {sum(r['waiting'] > 0 for r in ok)}, got 'try again' before the press {sum(bool(r['refusedBefore']) for r in ok)}, IGNORED {len(ig)}")
    good = sorted(r['promptMs'] for r in ok if r['promptMs'] is not None)
    if good: print('   stopped after ms: median', st.median(good), 'slowest', good[-1], '| Ctrl+C taken', dict(collections.Counter(r['ctrlCTaken'] for r in ok)), 'times')
    for k, n in collections.Counter((r['ctrlCTaken'], r['stillQueued'] > 0, r['retryPlanned'], str(r['direct']), r['stoppedByDirect'], r.get('stoppedBySignal'), r['stillFlooding'] > 0) for r in ig).items():
        print(f'   ignored {n}: Ctrl+C taken {k[0]}, still queued {k[1]}, retry planned {k[2]}, direct write {k[3]}, that stopped it {k[4]}, a signal stopped it {k[5]}, still flooding {k[6]}')
    for r in a[:1] + [r for r in a if 'err' in r][:3]: print('   e.g.', json.dumps(r))
