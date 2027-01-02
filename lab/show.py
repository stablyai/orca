import json,sys,os
B=os.path.expanduser('~/.cache/blp/r/')
for n in sys.argv[1:]:
  d=json.load(open(B+n+'/result.json'))
  print(f"{n:14} ready {d['readyMs']} open {sorted(d['open'])[2]} key1 {d['firstKey']} p50 {d['keyP50']} max {d['keyMax']} kf {d.get('keyFaults')} open6 {d['open6']} {d.get('openFaults')} flood {d['floodMs']} {d.get('floodFaults')} open1 {d['open'][0]} warmkey {d.get('warmKey')}")
  for k in('early','rest','used','later'):
    if k in d:
      r=d[k]; p=r.get('parts',{}); print(f"   {k:6} pss {r['pss']} own {r['own']} prog {r['program']} cached {r['cached']} ",{x:v[1] for x,v in p.items() if x in('.text','.bun','.rodata')})
