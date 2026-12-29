import sys,collections
R=[l.split() for l in open(sys.argv[1])]; R=[(float(a),k,n,d) for a,k,n,d in R if a]
R.sort(); t0=R[0][0]; print('minutes',(R[-1][0]-t0)/6e4)
print('trims',[round((r[0]-t0)/6e4,1) for r in R if r[1]=='trim'])
A=[r for r in R if not r[1].endswith('-end') and r[1]!='trim']
c=collections.defaultdict(list)
for t,k,n,d in A: c[(k,n.rsplit('-',1)[0] if k.startswith('binary') else n)].append(t)
for k,v in sorted(c.items(),key=lambda x:-len(x[1]))[:60]:
    g=sorted(b-a for a,b in zip(v,v[1:])); print(len(v),*k,'gap p50 %.1fs'%(g[len(g)//2]/1e3) if g else '','minutes %d-%d'%((v[0]-t0)/6e4,(v[-1]-t0)/6e4))
print('per minute use/exempt'); m=collections.Counter(); e=collections.Counter()
for t,k,n,d in A: (m if k.endswith('use') else e)[int((t-t0)/6e4)]+=1
print(' '.join(f'{i}:{m[i]}/{e[i]}' for i in range(int((R[-1][0]-t0)/6e4)+1)))
