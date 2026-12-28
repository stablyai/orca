"""LAB ONLY. sum2.py <file...>: presses per arm and case of servers.mjs, each one judged by its own recorded facts."""
import collections, json, statistics as st, sys
D = collections.defaultdict(list)
for f in sys.argv[1:]:
    for l in open(f):
        r = json.loads(l)
        if r['ev'] == 'press': D[r['case'], r['arm']].append(r)
        elif r['ev'] not in ('start', 'end'): print(json.dumps(r)[:900])
for (c, a), rs in sorted(D.items()):
    live = [r for r in rs if r['flood'] > 0 and r['group'] != r['shell'] and r['group'] > 1]; ig = [r for r in live if r['ms'] is None]; ok = sorted(r['ms'] for r in live if r['ms'] is not None)
    steps = collections.Counter(h[0] for r in live for h in r['steps'])
    print(f"{c:7}{a}: {len(rs)} presses, with a live flood in the foreground {len(live)}, IGNORED {len(ig)}, median {st.median(ok) if ok else None}, slowest {ok[-1] if ok else None}, steps {dict(steps)}")
    for k, n in collections.Counter((r['steps'][-1][0] if r['steps'] else 'none', bool(r['stillFlooding']), r.get('stoppedBy')) for r in ig).items(): print(f'     ignored {n}: last step seen {k[0]}, still flooding {k[1]}, stopped by {k[2]}')
