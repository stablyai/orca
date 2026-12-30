# LAB ONLY. data-check.py <result.json>...   for result-next/DATA-CHECK.md
# Every pass of every start: which rows, any empty, any value not a number above 0
import json,sys,glob,os,collections,math
good=lambda v: isinstance(v,(int,float)) and math.isfinite(v)
def walk(f):
    try: j=json.load(open(f))
    except Exception as e: return print('??',f.split('cells/')[-1],type(e).__name__)
    if not isinstance(j,list) or not j or not isinstance(j[0],dict): return print('other shape',f.split('cells/')[-1],type(j).__name__, list(j)[:6] if isinstance(j,dict) else '')
    runs=[x for x in j if 'passes' in x]; g=collections.defaultdict(lambda:[0,0,set(),0,0,set()])
    for x in runs:
        q=g[x.get('runtime','-')]; q[0]+=1; q[5].add(x['arm'])
        for p in x['passes']:
            q[1]+=1; q[2].add(tuple(p)); q[3]+= not p
            q[4]+=sum(not(good(v[0]) and good(v[1]) and v[1]>0 and v[0]>=0) for v in p.values())
    zero=sum(v[0]==0 for x in runs for p in x['passes'] for v in p.values())
    s='; '.join(f"{t}: {q[0]} starts {sorted(q[5])}, {q[1]} passes, rows {sorted(len(k) for k in q[2])}, empty {q[3]}, bad {q[4]}" for t,q in g.items())
    m=[x for x in j if x.get('mode')=='mem']
    mm=f" | memory {len(m)}, not above 0: {sum(not(good(x['heap']) and x['heap']>0 and x['rss']>0) for x in m)}" if m else ''
    gc=sum(len(v[2]) for x in runs for p in x['passes'] for v in p.values() if len(v)>2 and isinstance(v[2],list))
    tr=f" | collections traced {sum(len(x['trace']['gcs']) for x in runs)}, starts without any {sum(not x['trace']['gcs'] for x in runs)}" if runs and 'trace' in runs[0] else ''
    print(f.split('cells/')[-1].split('/',1)[-1],'|',s,f'| zero cpu {zero}',mm,f'| gc inside rows {gc}' if gc else '',tr)
for f in sys.argv[1:]: walk(f)
