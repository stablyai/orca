"""Root only: file pages of a process. Which pages of its program file a process has mapped, by section and by .bun part; and which are in the page cache."""
import sys,struct,os,mmap,ctypes,json,re
pid,exe=int(sys.argv[1]),sys.argv[2]; P=4096
# Before this script reads the file itself.
libc=ctypes.CDLL(None,use_errno=True); f=open(exe,'rb'); L=os.path.getsize(exe); mm=mmap.mmap(f.fileno(),0,flags=mmap.MAP_PRIVATE,prot=mmap.PROT_READ|mmap.PROT_WRITE)
n=(L+P-1)//P; vec=(ctypes.c_ubyte*n)(); libc.mincore.argtypes=[ctypes.c_void_p,ctypes.c_size_t,ctypes.c_void_p]
base=ctypes.addressof(ctypes.c_char.from_buffer(mm)); libc.mincore(base,L,vec); cached={i for i in range(n) if vec[i]&1}
class D:
  def __getitem__(s,k): f.seek(k.start); return f.read(k.stop-k.start)
  def index(s,c,o): f.seek(o); return o+f.read(200).index(c)
d=D(); f=open(exe,'rb',0); u=lambda a,o:struct.unpack(a,d[o:o+struct.calcsize(a)])
shoff,=u('<Q',40); shn,shstr=u('<HH',60)
S=[u('<IIQQQQIIQQ',shoff+i*64) for i in range(shn)]
st=S[shstr][4]
name=lambda o:d[st+o:d.index(b'\0',st+o)].decode()
sec=[(name(s[0]),s[3],s[4],s[5],s[1]) for s in S if s[2]&2 and s[1]!=8]
pres={}
with open(f'/proc/{pid}/pagemap','rb',0) as pm:
  for l in open(f'/proc/{pid}/maps'):
    m=re.match(r'(\w+)-(\w+) (\S+) (\w+) \S+ \d+\s*(.*)',l)
    if not m or os.path.realpath(m[5])!=os.path.realpath(exe): continue
    a,b,off=int(m[1],16),int(m[2],16),int(m[4],16)
    pm.seek(a//P*8); buf=pm.read((b-a)//P*8)
    for i in range(len(buf)//8):
      v,=struct.unpack_from('<Q',buf,i*8)
      if v>>63: pres[(off//P)+i]=(m[3],bool(v>>61&1))
def secof(p):
  best=None;ov=0
  for nm,addr,off,sz,t in sec:
    o=min(off+sz,(p+1)*P)-max(off,p*P)
    if o>ov: best,ov=nm,o
  return best or '(none)'
T={}
for p in range(n):
  s=secof(p); t=T.setdefault(s,[0,0,0]); t[0]+=1; t[1]+=p in pres; t[2]+=p in cached
print(f'{"section":24} {"file":>7} {"mapped":>7} {"cached":>7}  MB')
for s,t in sorted(T.items(),key=lambda x:-x[1][0]):
  if t[0]>25: print(f'{s:24} '+' '.join(f'{x*P/1048576:7.2f}' for x in t))
print('total '+' '.join(f'{sum(t[i] for t in T.values())*P/1048576:.2f}' for i in range(3)))
if len(sys.argv)>4:
  # pages that lie between touched ones only because the kernel maps 16 at a time are not told apart here; RULE of thumb: compare with fault_around 4096
  print('dirty/anon copies', sum(1 for v in pres.values() if not v[1])*P/1048576)
if len(sys.argv)>3: json.dump(sorted(pres),open(sys.argv[3],'w'))
