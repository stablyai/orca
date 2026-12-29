# replay: chance that a hand-back overlaps a message, at a random quiet moment (main) and at the first pause (fix)
import sys,bisect,random
R=[l.split() for l in open(sys.argv[1])]; R=[(float(a),k,n,d) for a,k,n,d in R]; R.sort(); t0=R[0][0]; T=(R[-1][0]-t0)
FLOW={'13','16','20'}
arr=[];use=[];iv=[]
STREAM={n for t,k,n,d in R if k.endswith('-end') and float(d)>60000}
for t,k,n,d in R:
    if k=='trim':continue
    if k.endswith('-end'):
        if n not in STREAM: iv.append((t-float(d)-t0,t-t0))
        continue
    if k.startswith('binary') and n.split('-')[1] in FLOW: continue
    arr.append(t-t0); iv.append((t-t0,t-t0+1))
    if k.endswith('use'): use.append(t-t0)
print('streams',STREAM); iv.sort()
dur=sorted(b-a for a,b in iv if b-a!=1); print('requests',len(dur),'ms p50 %.1f p90 %.1f p99 %.1f max %.0f'%tuple(dur[int(len(dur)*p)] for p in(.5,.9,.99,.9999)))
starts=[a for a,b in iv]; import itertools
mx=list(itertools.accumulate((b for a,b in iv),max))
def hit(t,w):
    i=bisect.bisect_right(starts,t+w)-1
    while i>=0 and mx[i]>=t:
        if iv[i][1]>=t: return True
        i-=1
    return False
def last(a,t):
    i=bisect.bisect_right(a,t)-1; return a[i] if i>=0 else -1e9
g=[b-a for a,b in zip(use,use[1:])]; print('longest use gaps min',[round(x/6e4,1) for x in sorted(g)[-12:]])
quiet=[(4*6e4,21.8*6e4),(24.5*6e4,43*6e4)]
random.seed(2)
def draw():
    a,b=random.choices(quiet,[b-a for a,b in quiet])[0]; return random.uniform(a,b)

import time
N=20000
def nearest(t,w):  # any message in progress or arriving inside [t-?]: use wider windows as near misses
    return hit(t,w)
for name,U,G in(('main',0,0),('user30',30,0),('user30+any5',30,5),('user30+any10',30,10),('user60+any10',60,10)):
    c={7.1:0,25.4:0,250:0,1000:0}; n=0; tim=time.time()
    while n<N and time.time()-tim<18:
        t=s=draw()
        while U and t<s+9e5 and (t-last(use,t)<U*1e3 or t-last(arr,t)<G*1e3 or hit(t,0)): t+=1000
        if t>43*6e4 or t>s+9e5: continue
        n+=1
        for w in c: c[w]+=hit(t,w)
    print(name,n,{w:'%.3f%%'%(100*v/n) for w,v in c.items()})
