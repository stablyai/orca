"""judge.py DIR OS: the rule in RULE.md, nothing else."""
import json,sys
from statistics import median as med
d,osn=sys.argv[1:]; V=('before','copy1','copy2','after'); bad=[]
R={}; 
for v in V:
  R[v]=[]
  for r in range(5):
    try: x=json.load(open(f'{d}/m-{v}-{r}/result.json'))
    except OSError as e: x={'error':str(e)}
    if 'error' in x: bad.append(f'round {v} {r}: '+x['error'][:200])
    R[v].append(x)
def judge(name,m,unit,limit=None,floor=0,cap=0):
  base=[m[v] for v in V[:3]]; n=max(base)-min(base); lim=limit if limit is not None else max(n,floor); diff=m['after']-m['before']
  q='UNANSWERED' if limit is None and n>cap else 'ok' if diff<=lim else 'HIGHER'
  if q!='ok': bad.append(name)
  print(f'{name:24}',*(f'{v} {m[v]:7.2f}' for v in V),f'{unit} | spread {n:.2f} limit {lim:.2f} | {diff:+.2f} {q}')
if not bad:
  for w,tot,cap in(('started',.2,1),('worked',1.4,3)):
    keys=(('codePss',.2),('pss',tot)) if osn=='linux' else (('rss',None),('own',None)) if osn=='windows' else (('foot',None),('rss',None))
    for k,l in keys: judge(f'{w} {k}',{v:med(sum(p[k] for p in x[w].values()) for x in R[v]) for v in V},'MB',l,.2,cap)
    for role in R['before'][0][w]: print('    ',w,role,{v:round(med(x[w][role][keys[0][0]] for x in R[v]),1) for v in V})
s=json.load(open(f'{d}/starts-warm.json')); N=len({x['r'] for x in s}); print('start rounds',N)
if N!={'linux':60,'windows':200,'mac':600}[osn]: bad.append('start rounds')
for role in('backend','scanner','host'):
  t={v:[x['ms'] for x in s if x['role']==role and x['name']==v and 'ms' in x] for v in V}
  if any(len(z)!=N for z in t.values()): bad.append(f'starts of {role}'); continue
  m={v:med(z) for v,z in t.items()}; judge(f'warm start {role}',m,'ms',.05*m['before'] if osn=='linux' else None,.02*m['before'],.05*m['before'])
print('VERDICT','PASS' if not bad else f'NOT PASSED {bad}'); sys.exit(bool(bad))
