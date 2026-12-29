import json,os,collections,re
M=os.path.expanduser('~/.cache/bun-arm/modules/')
meta=json.load(open(M+'min.meta.json')); inp=meta['inputs']; out=[v for k,v in meta['outputs'].items() if k.endswith('min.js')][0]['inputs']
size={k:v['bytesInOutput'] for k,v in out.items()}
log=json.load(open(M+'log-b.60')); L=log['l']
ran={l[0]:l for l in L}
print('bundle inputs',len(size),sum(size.values())/1e6,'ran',len(ran),'mem',log['mem'])
keys=set(size)
def nk(n): return n
miss=[n for n in ran if n not in keys]; print('ran but unmatched',len(miss),miss[:5])
eager={k for k in ran if k in keys}
print('eager MB',sum(size[k] for k in eager)/1e6, 'lazy MB',sum(size[k] for k in keys-eager)/1e6)
print('unwrapped entry etc', [k for k in keys-eager if k.endswith('orcad/main.ts')])
def grp(k):
  if 'node_modules/' in k: 
    p=k.split('node_modules/')[-1].split('/'); return 'npm:'+('/'.join(p[:2]) if p[0][0]=='@' else p[0])
  p=k.split('/'); return '/'.join(p[:3]) if len(p)>3 else '/'.join(p[:2])
c=collections.Counter(); h=collections.Counter(); t=collections.Counter(); lz=collections.Counter()
for k in keys:
  if k in eager: c[grp(k)]+=size[k]; h[grp(k)]+=ran[k][5]; t[grp(k)]+=ran[k][4]
  else: lz[grp(k)]+=size[k]
print('heap sum MB',sum(l[5] for l in L)/1e6,'self ms',sum(l[4] for l in L), 'last t',max(l[3] for l in L))
print('%-55s %8s %8s %7s %8s'%('group','eagerKB','heapKB','ms','lazyKB'))
for g,v in c.most_common(110): print('%-55s %8.0f %8.0f %7.1f %8.0f'%(g,v/1e3,h[g]/1e3,t[g],lz[g]/1e3))
print('BIG FILES'); 
for k in sorted(eager,key=lambda k:-size[k])[:45]: print('%7.0f %7.0f %s'%(size[k]/1e3,ran[k][5]/1e3,k))
