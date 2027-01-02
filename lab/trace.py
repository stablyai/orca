import re,sys,struct,collections
b=open(sys.argv[2],'rb').read(); ph,=struct.unpack_from('<Q',b,32); n,=struct.unpack_from('<H',b,56)
L=[struct.unpack_from('<IIQQQQQQ',b,ph+56*i) for i in range(n)]; L=[(s[3]&~4095,(s[3]+s[6]+4095)&~4095) for s in L if s[0]==1 and not s[1]&2]
main=None; c=collections.Counter(); ex={}
for l in open(sys.argv[1]):
  pid,rest=l.split(None,1)
  if main is None: main=pid
  m=re.match(r'(?:<\.\.\. )?(mmap|mprotect|pkey_mprotect|munmap|mremap|madvise|process_vm_writev|ptrace|remap_file_pages)\((0x[0-9a-f]+|NULL), (\d+)(.*)',rest)
  if '/mem"' in rest and 'proc' in rest: c['open /proc/*/mem']+=1; ex.setdefault('mem',l)
  if not m: continue
  c['all '+m[1]]+=1
  if m[2]=='NULL': continue
  a=int(m[2],16); e=a+int(m[3]); 
  if any(a<y and x<e for x,y in L): k=m[1]+' on non-writable program segments '+(re.sub(r'.*?(MADV_\w+|PROT_[\w|]+).*',r'\1',m[4].strip())); c[k]+=1; ex.setdefault(k,l.strip())
for k,v in sorted(c.items()): print(v,k)
for k,v in ex.items(): print('e.g.',v[:200])
