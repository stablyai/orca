"""LAB ONLY. gate.py <try.jsonl>: may the main run start? Every arm ran, every line is there, and logging costs next to nothing."""
import json, statistics as st, sys, tempfile, os, time
rows = [json.loads(l) for l in open(sys.argv[1])]
ms, bad = {}, [r for r in rows if r['ev'] in ('failed-block', 'mux-error')]
for r in rows:
    if r['ev'] == 'block':
        ms.setdefault(r['arm'], []).extend(r['ms'])
        print(r['arm'], r['hops'], 'whole', r['whole'], 'shell owned', r['shellOwned'], 'queued', r['queued'], len(r['ms']))
    elif r['ev'] == 'ignored':
        print(json.dumps(r)[:6000])
f = os.path.join(tempfile.mkdtemp(), 'x'); t = time.perf_counter()
for _ in range(3000):
    with open(f, 'a') as h:
        h.write('{"hop":"server-received","t":1798396140541,"id":"0123456789abcdef0123456789abcdef"}\n')
print('one log line costs about', round((time.perf_counter() - t) / 3000 * 1e6), 'us, six per press')
gaps = []
for arm in ('NN', 'NB', 'BN', 'BB'):
    a, b = ms.get(arm, []), ms.get(arm + '-', [])
    if len(a) < 90 or len(b) < 90:
        bad.append(arm + ' has too few presses'); continue
    gaps.append(st.median(a) - st.median(b))
    print(arm, 'logged p50', st.median(a), 'p95', sorted(a)[int(len(a) * .95)], '| unlogged p50', st.median(b), 'p95', sorted(b)[int(len(b) * .95)])
print('mean gap of the medians', round(st.mean(gaps), 2) if gaps else None, 'ms (at most 2)'); print('bad', json.dumps(bad)[:3000])
sys.exit(1 if bad or not gaps or st.mean(gaps) > 2 else 0)
