import glob,json,random,sys,os
from statistics import mean
D={}; bad=[]
for d in sorted(glob.glob(sys.argv[1]+'/part-*')):
  for r in range(30):
    for v in('before','copy1','after'):
      try: x=json.load(open(f'{d}/m-{v}-{r}/result.json'))
      except OSError as e: x={'error':str(e)}
      if 'error' in x: bad.append((d,v,r,x['error'][:150])); continue
      D.setdefault((d,r),{})[v]=x['worked']
R=[x for x in D.values() if len(x)==3]; tot=lambda x:sum(p['pss'] for p in x.values())
def ci(z):
  q=random.Random(1); s=sorted(mean(q.choices(z,k=len(z))) for _ in range(10000)); return f'{mean(z):+.2f} MB, 95% {s[250]:+.2f} to {s[9749]:+.2f}',s[9749]
print('rounds',len(R),'bad',bad[:5]); t,up=ci([tot(x['after'])-(tot(x['before'])+tot(x['copy1']))/2 for x in R]); print('after minus before/copy1',t); print('copy1 minus before      ',ci([tot(x['copy1'])-tot(x['before']) for x in R])[0])
for k in R[0]['after']: print('  ',k,'after',ci([x['after'][k]['pss']-(x['before'][k]['pss']+x['copy1'][k]['pss'])/2 for x in R])[0],'| copy1',ci([x['copy1'][k]['pss']-x['before'][k]['pss'] for x in R])[0])
ok=not bad and len(R)==120 and up<=1.4; print('VERDICT','PASS' if ok else 'NOT PASSED'); sys.exit(not ok)
