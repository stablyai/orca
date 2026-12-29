# Whole-run simulation for RULE3 from the readings of run 52314815950. Usage: size3.py <quiet jobs> <quiet rounds> <busy jobs> <busy rounds> <busy jobs on serve arm64> <speed jobs> <runs>
import json,glob,math,random,statistics as st,multiprocessing as mp,sys,os,pickle
R='/home/neil/.cache/bun-arm/trim2/final/r/'
POOL=int(os.environ.get('POOL','1'))
G=('serve-node-x64','serve-node-arm64','ssh-node-x64','ssh-node-arm64')
def z_t(p,df): # Student quantile, upper tail p
    z=st.NormalDist().inv_cdf(1-p)
    return z+(z**3+z)/(4*df)+(5*z**5+16*z**3+3*z)/(96*df**2)+(3*z**7+19*z**5+17*z**3-15*z)/(384*df**3)
def load(g,k):
    J=[]
    for f in sorted(glob.glob(f'{R}trim-{g}-{k}-*/*.jsonl')):
        d={}
        for l in open(f):
            x=json.loads(l)
            if 'r' in x and 'v' in x: d[x['op']+str(x.get('after','')),x['r'],x['v']]=x
        J.append(d)
    return J
P=lambda w:lambda d,o,r,v:d[o,r,v][w]['Private_Dirty']
def rows(g):
    S,M=load(g,'speed'),load(g,'memory'); E=range(0,40,2); O=range(1,40,2); A=range(40); out={}
    def add(name,J,op,rounds,f,lim,kind,gain=False):
        X=[[[f(d,op,r,v) for r in rounds] for v in ('rel','same','main','fix')] for d in J]
        mid=st.mean if op=='busy' else st.median
        lv=[mid([z for j in X for z in j[a]]) for a in range(4)]
        L=lim if lim else max(2,.02*min(lv[2],lv[0]))
        # everything as a deviation from its own build; percent rows relative to it
        D=[[[(z/lv[a]-1)*100 if kind=='%' else z-lv[a] for z in j[a]] for a in range(4)] for j in X]
        out[name]=dict(X=D,L=L,mid='mean' if op=='busy' else 'median',set='speed' if J is S else 'busy' if op=='busy' else 'quiet',shift=st.mean(mid([j[3][r]-j[2][r] for r in range(len(j[2]))]) for j in X) if gain else 0,gain=gain and 'busy' not in name)
    add('typing',S,'typingFlood',A,lambda d,o,r,v:st.median(d[o,r,v]['a']),.5,'ms')
    add('output',S,'output50',A,lambda d,o,r,v:d[o,r,v]['a'][0],1,'%')
    add('first start',S,'up',E,lambda d,o,r,v:d[o,r,v]['start'],2,'%')
    add('later start',S,'up',O,lambda d,o,r,v:d[o,r,v]['start'],3,'%')
    for w in ('server','daemon'):
        s=w=='server'
        add(w+' first',S,'idle',E,P(w),0,'MB',s); add(w+' later',S,'idle',O,P(w),0,'MB',s); add(w+' after work',S,'memory12',A,P(w),0,'MB',s)
        add(w+' quiet',M,'rested',range(3),P(w),0,'MB'); add(w+' work+quiet',M,'memory300',range(3),P(w),0,'MB')
        add(w+' busy',M,'busy',range(3,8),lambda d,o,r,v,w=w:st.mean(d[f'busy{m}',r,v][w]['Private_Dirty'] for m in range(4,16)),0,'MB',s)
    return out
def interval(x,p): return st.mean(x),z_t(p,len(x)-1)*st.stdev(x)/math.sqrt(len(x))
def one(q,N,n,rnd):
    """One simulated group of a row: job values of fix-main and of the control."""
    mid=st.mean if q['mid']=='mean' else st.median; X=q['X']; three=q['set']!='speed'; T=[];C=[]
    for _ in range(N):
        j=rnd.choice(X); k=len(j[0]); t=[];c=[]
        for _ in range(n):
            if q['set']=='quiet' and POOL: j=rnd.choice(X)
            r=rnd.randrange(k); m=[j[a][r] for a in (0,1,2)]; rnd.shuffle(m); f=j[3][r]
            if three:
                # further copies of fix: how fix deviates from its build in other rounds of that job, placed on this round's level
                ff=[f]+([rnd.choice(rnd.choice(X)[3]) for _ in '12'] if q['set']=='quiet' and POOL else [rnd.choice(j[3]) for _ in '12'])
                t.append(mid(ff)-mid(m)); c.append(m[0]-(m[1]+m[2])/2 if q['mid']=='mean' else mid(m)-mid([rnd.choice(rnd.choice(X))[r2] if False else rnd.choice(rnd.choice(X)[rnd.randrange(3)]) for r2 in range(3)]))
            else: t.append(f-m[0]); c.append(m[1]-m[0])
        T.append(mid(t)+q['shift']); C.append(mid(c))
    return T,C
def centre(q):
    # no-effect change: remove what the old run happened to show, also after taking medians
    rnd=random.Random(1); b=[one({**q,'shift':0},10,10,rnd) for _ in range(150)]
    return st.mean(st.mean(t) for t,_ in b), st.mean(st.mean(c) for _,c in b)
def work(a):
    seed,Q,size,runs=a; rnd=random.Random(seed); names=[n for n in Q[G[0]] if n!='daemon busy' or size['daemonbusy']]; m=len(names)*4; res=[]
    for _ in range(runs):
        fail=dict(margin=set(),control=set(),level=set(),guard=set(),gain=set())
        for n in names:
            worse=0
            for g in G:
                q=Q[g][n]; N,k=(size['big'] if g=='serve-node-arm64' and q['set']=='busy' else size[q['set']]) if q['set']!='speed' else (size['speed'],20 if 'start' in n or 'first' in n or 'later' in n else 40)
                T,C=one(q,N,k,rnd); T=[z-q['c'][0] for z in T]; C=[z-q['c'][1] for z in C]
                mean,h=interval(T,.025); L=q['L']
                if mean+h>=L: fail['margin'].add((g,n))
                c,ch=interval(C,.05)
                if abs(c)+ch>=L: fail['control'].add((g,n))
                worse+=mean-h>0
                a_,b_=interval(T,.05/m)
                if a_-b_>0: fail['level'].add((g,n))
                if q['gain'] and mean+h>=0: fail['gain'].add((g,n))
            if worse>=2: fail['guard'].add(('all',n))
        res.append(fail)
    return res
if __name__=='__main__':
    a=list(map(int,sys.argv[1:])); size=dict(quiet=(a[0],a[1]),busy=(a[2],a[3]),big=(a[4],a[3]),speed=a[5],daemonbusy=int(os.environ.get('DAEMON','0'))); runs=a[6]
    cache='/home/neil/.cache/bun-arm/drift/size3.pkl'
    with mp.Pool(8) as p:
        if os.path.exists(cache): Q=pickle.load(open(cache,'rb'))
        else:
            Q=dict(zip(G,p.map(rows,G)))
            flat=[(g,n) for g in G for n in Q[g]]
            for (g,n),c in zip(flat,p.map(centre,[Q[g][n] for g,n in flat])): Q[g][n]['c']=c
            pickle.dump(Q,open(cache,'wb'))
        r=[f for l in p.map(work,[(s,Q,size,runs//8) for s in range(8)]) for f in l]
    n=len(r); print('sizes',size,'runs',n)
    for k in ('margin','control','level','guard','gain'): print(f'  no failure by {k:8}: {100*sum(not f[k] for f in r)/n:.0f}%')
    print(f'  provably-worse and guard together: {100*sum(not f["level"] and not f["guard"] for f in r)/n:.0f}%')
    print(f'  WHOLE RUN PASSES: {100*sum(not any(f.values()) for f in r)/n:.0f}%')
    import collections
    for k in ('margin','control','level','guard'):
        c=collections.Counter(x for f in r for x in f[k]); print(' ',k,[(f'{g[:-5] if 0 else g} {w}',f'{100*v/n:.0f}%') for (g,w),v in c.most_common(9) if v/n>=.01])
