# How often do the rows "work plus 5 quiet minutes" (server) pass if high readings cluster? sticky.py <jobs> <rounds>
import sys,os,random,math,statistics as st,pickle
sys.argv=[sys.argv[0]]+sys.argv[1:]; sys.path.insert(0,os.path.dirname(os.path.abspath(__file__)))
from sizing3 import load,interval
random.seed(3); N,R=int(sys.argv[1]),int(sys.argv[2])
for g in('serve-node-x64','serve-node-arm64'):
    J=load(g,'memory'); V=('rel','same','main','fix')
    med=[st.median(d['memory300',r,v]['server']['Private_Dirty'] for d in J for r in range(3)) for v in V]
    X=[[[d['memory300',r,v]['server']['Private_Dirty']-med[i] for i,v in enumerate(V)] for r in range(3)] for d in J]
    flat=[x for j in X for x in j]; far=[z for x in flat for z in x if z>50]; near=[[min(z,50) if z<=50 else 0 for z in x] for x in flat]
    p=len(far)/sum(map(len,flat)); L=.02*min(med[0],med[2])
    for name,level,rho in(('independent',None,0),('by job, best fit',"job",.05),('by job, worst fit',"job",.35),('by copy, best fit',"copy",.1),('by copy, worst fit',"copy",.45)):
        ok=c_ok=both=0; T=1200; P=max(p,.033)
        beta=lambda: random.betavariate(P*(1-rho)/rho,(1-P)*(1-rho)/rho) if rho else P
        for _ in range(T):
            t=[];c=[]
            for _ in range(N):
                pj=beta(); pc=[beta() if level=='copy' else pj for _ in range(9)]; dt=[];dc=[]
                for _ in range(R):
                    n=random.choice(near); k=random.choice(near); b=[n[0],n[1],n[2],n[3],random.choice(near)[3],random.choice(near)[3],k[0],k[1],k[2]]
                    b=[z+(random.choice(far) if random.random()<q else 0) for z,q in zip(b,pc)]
                    dt.append(st.median(b[3:6])-st.median(b[:3])); dc.append(st.median(b[6:])-st.median(b[:3]))
                t.append(st.median(dt)); c.append(st.median(dc))
            m,h=interval(t,.025); a=m+h<L; m,h=interval(c,.05); b_=abs(m)+h<L
            ok+=a;c_ok+=b_;both+=a and b_
        print(f'{g} {N}x{R} rate {P:.3f} {name:20} test {100*ok/T:.0f}% control {100*c_ok/T:.0f}% both {100*both/T:.0f}%')
