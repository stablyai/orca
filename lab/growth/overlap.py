# overlap.py <files>: slowest key and request overlapping a hand-back or a sham moment (window = median hand-back)
import json,random,statistics as st,sys
rows=[json.loads(l) for f in sys.argv[1:] for l in open(f)]
p=[r for r in rows if r['op']=='poke']
took=[r['trim'][3]-r['trim'][2] for r in p if r['trim'][1]=='asked']; w=st.median(took)
q=lambda a,x:sorted(a)[min(len(a)-1,int(len(a)*x))]
print('hand-backs',len(took),'ms p50 %.1f max %.1f'%(w,max(took)),'returned MB p50 %.0f'%st.median(r['trim'][4]-r['trim'][5] for r in p if r['trim'][1]=='asked'))
random.seed(1)
for k in('keys','asks'):
    v={'asked':[],'sham':[]}; back=[]
    for r in p:
        kind,b,e=r['trim'][1:4]
        if kind=='sham': e=b+w
        v[kind].append(max([d for at,d in r[k] if at<=e and at+d>=b] or [0])); back+=[d for at,d in r[k]]
    for n,x in(('p50',.5),('p99',.99),('max',1)):
        d=[]
        for _ in range(4000):
            s=random.sample(v['sham'],len(v['sham'])); h=len(s)//2; d.append(abs(q(s[:h],x)-q(s[h:],x)))
        print(k,n,'hand-back %.2f sham %.2f diff %+.2f | limit by recipe %.2f'%(q(v['asked'],x),q(v['sham'],x),q(v['asked'],x)-q(v['sham'],x),q(d,.95)))
    worst=q(v['asked'],.5); print(' ',k,'of all: p50 %.2f p99 %.2f p99.9 %.2f max %.2f; slower than the median overlapping one: %.2f%%'%(q(back,.5),q(back,.99),q(back,.999),q(back,1),100*sum(d>worst for d in back)/len(back)))
