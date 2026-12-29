# Sizing of the third #88510 run from the per-server spread of run 52314815950. No result of a new run is used.
import json,glob,math,random,statistics as st,multiprocessing as mp
R='/home/neil/.cache/bun-arm/trim2/final/r/'
V=('rel','same','main','fix')
def tq(n):
    df=n-1; z=1.95996; return z+(z**3+z)/(4*df)+(5*z**5+16*z**3+3*z)/(96*df*df)
def load(g):
    J=[]
    for f in sorted(glob.glob(f'{R}trim-{g}-memory-*/*.jsonl')):
        d={}
        for l in open(f):
            x=json.loads(l)
            if 'r' in x and 'v' in x: d[x['op']+str(x.get('after','')),x['r'],x['v']]=x
        J.append(d)
    return J
def val(d,op,w,r,v):
    if op=='busy': return st.mean(d[f'busy{m}',r,v][w]['Private_Dirty'] for m in range(4,16))
    return d[op,r,v][w]['Private_Dirty']
def group(g):
    random.seed(g); J=load(g); out=['== '+g]
    for w in ('server','daemon'):
        for op,rounds in (('rested',range(3)),('memory300',range(3)),('busy',range(3,8))):
            X=[[[val(d,op,w,r,v) for r in rounds] for v in V] for d in J]
            L=max(2,.02*st.mean(z for j in X for z in j[2]))
            mid=st.mean if op=='busy' else st.median
            am=[mid([z for j in X for z in j[a]]) for a in range(4)]
            res=[];dif=[]
            for j in X:
                for r in range(len(rounds)):
                    e=[j[a][r]-am[a] for a in range(4)]; c=st.median(e); res+=[z-c for z in e]; dif+=[e[3]-e[2],e[1]-e[0]]
            trim=lambda q: sorted(q)[len(q)//10:-(len(q)//10)]
            k=(st.stdev(trim(dif))/math.sqrt(2))/st.stdev(trim(res)); res=[z*k for z in res]
            # is there a difference between machines that more rounds would not remove?
            dj=[[ (j[3][r]-am[3])-(j[2][r]-am[2]) for r in range(len(rounds))] for j in X]
            n=len(rounds); F=n*st.variance([st.mean(q) for q in dj])/st.mean(st.variance(q) for q in dj)
            far=[sum(abs(z-am[a])>50 for j in X for z in j[a]) for a in range(4)]
            row=[]
            for N,m in (((20,8),(20,10),(24,10)) if op=='busy' else ((8,4),(8,6))):
                ok=okc=0; T=600
                for _ in range(T):
                    x=[];c=[]
                    for _ in range(N):
                        q=[];qc=[]
                        for _ in range(m):
                            a=random.choices(res,k=6); q.append(mid(a[:3])-mid(a[3:]))
                            qc.append(((a[0]-mid(a[1:3]))+(a[3]-mid(a[4:6])))/2)
                        x.append(mid(q));c.append(mid(qc))
                    s=lambda y:(st.mean(y),tq(N)*st.stdev(y)/math.sqrt(N))
                    a,b=s(x);ok+=a+b<L; a,b=s(c);okc+=abs(a)+b<L
                row.append(f'{N}x{m}:{100*ok/T:.0f}/{100*okc/T:.0f}')
            out.append(f'{w:6} {op:9} limit {L:4.1f} diff sd {st.stdev(dif):5.1f} F {F:4.1f} far {far}  '+' '.join(row))
    return '\n'.join(out)
if __name__=='__main__':
    with mp.Pool(4) as p:
        for o in p.imap(group,('serve-node-x64','serve-node-arm64','ssh-node-x64','ssh-node-arm64')): print(o,flush=True)
