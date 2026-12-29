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


base_arr=[x for x in arr if 24.5*6e4<x<43*6e4]; base_use=[x for x in use if 24.5*6e4<x<43*6e4]; L=18.5*6e4
for K in(1,2,3,5,8):
    for U,G in((30,0),(30,5),(30,10)):
        ok=tot=0;wait=[]
        for rep in range(40):
            sh=[random.uniform(0,L) for _ in range(K)]
            m=lambda b:sorted((x-24.5*6e4+q)%L for x in b for q in sh)
            a,u=m(base_arr),m(base_use)
            for _ in range(20):
                s0=t=random.uniform(2*6e4,L-6e4); 
                while t<L and (t-last(u,t)<U*1e3 or t-last(a,t)<G*1e3): t+=1000
                tot+=1
                if t<L: ok+=1; wait.append((t-s0)/1e3)
        wait.sort(); print('clients',K,'pause',U,G,'found %d%%'%(100*ok/tot),'wait p50 %.0f p90 %.0f s'%(wait[len(wait)//2],wait[int(len(wait)*.9)]) if wait else '')
