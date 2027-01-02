"""hist.py EXE PAGES.json: mapped pages per MB of .bun, with what the bytes look like"""
import sys,json,struct,re
exe,pg=sys.argv[1],set(json.load(open(sys.argv[2]))); d=open(exe,'rb').read(); P=4096
shoff,=struct.unpack_from('<Q',d,40); n,ss=struct.unpack_from('<HH',d,60); S=[struct.unpack_from('<IIQQQQIIQQ',d,shoff+i*64) for i in range(n)]; st=S[ss][4]
for s in S:
  nm=d[st+s[0]:d.index(b'\0',st+s[0])].decode()
  if nm!=(sys.argv[3] if len(sys.argv)>3 else '.bun'): continue
  o,z=s[4],s[5]; print(nm,hex(o),z/1048576)
  B=1<<20
  for a in range(o,o+z,B):
    b=min(a+B,o+z); ps=range(a//P,(b+P-1)//P); m=sum(p in pg for p in ps)/256; x=d[a:b]; asc=sum(32<=c<127 for c in x[::7])/len(x[::7]); zero=x[::3].count(0)/len(x[::3])
    t=[u.decode() for u in re.findall(rb'[\x20-\x7e]{18,}',x)]; print(f'+{(a-o)>>20:3} mapped {m:.2f} ascii {asc:.2f} zero {zero:.2f}',t[len(t)//2][:70] if t else '')
