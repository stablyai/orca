import os,glob,shutil,hashlib,re,subprocess,time,json,signal,sys
M=os.path.expanduser('~/.cache/bun-arm/modules/'); SRC=os.path.expanduser('~/.cache/bun-arm/drift/trimpkg/lab/slots/main')
def prep(v):
  W=M+'m-'+v
  if os.path.exists(W): return
  subprocess.run(['cp','-a','--reflink=auto',SRC,W],check=True)
  bd=os.path.dirname(glob.glob(W+'/orcad-0*/orcad-boot.js')[0]); shutil.rmtree(bd+'/.orcad-compile-cache',ignore_errors=True)
  s=open(M+v+'.js').read(); s,n=re.subn(r'if\(o\.nonce!==\w\|\|!s\|\|\w!==void 0&&o\.artifactVersion!==\w\)','if(false)',s); assert n==1
  sh=lambda f:hashlib.sha256(open(f,'rb').read()).hexdigest()
  def sub(f,o,n):
    t=open(f).read(); assert o in t; open(f,'w').write(t.replace(o,n))
  a=sh(bd+'/orcad-server.js'); open(bd+'/orcad-server.js','w').write(s)
  b=sh(bd+'/orcad-boot.js'); sub(bd+'/orcad-boot.js',a,sh(bd+'/orcad-server.js')); sub(bd+'/orcad.js',b,sh(bd+'/orcad-boot.js'))
def run(v,wait=40):
  W=M+'m-'+v; B=W+'-base'
  for d in('h','u'): os.makedirs(B+'/'+d,exist_ok=True)
  bd=os.path.dirname(glob.glob(W+'/orcad-0*/orcad-boot.js')[0]); node=glob.glob(W+'/runtimes/node-*/bin/node')[0]
  env=dict(HOME=B+'/h',USER='bench',SHELL='/bin/bash',PATH='/usr/bin:/bin',LANG='C.UTF-8',TERM='xterm-256color',ORCA_USER_DATA=B+'/u',ORCA_BACKGROUND_LAUNCH='1',ORCA_TELEMETRY_DISABLED='1',DO_NOT_TRACK='1',ORCA_ORCAD_MANAGED_ACTIVATION_ROOT=B+'/act')
  t=time.time(); p=subprocess.Popen([node,'--disable-wasm-trap-handler','--wasm-max-mem-pages=1024','--max-semi-space-size=8',bd+'/orcad.js','--json','--port','0'],env=env,cwd=B+'/h',stdout=subprocess.PIPE,stderr=open(M+'mem-err-'+v,'w'))
  l=p.stdout.readline(); st=time.time()-t; assert b'ready' in l,(v,l)
  time.sleep(wait); r=open(f'/proc/{p.pid}/smaps_rollup').read(); g=lambda k:int(re.search(k+r': +(\d+)',r)[1])/1024
  o=dict(v=v,start=round(st,2),priv=round(g('Private_Dirty'),1),pss=round(g('Pss'),1),rss=round(g('Rss'),1))
  p.send_signal(signal.SIGTERM)
  try: p.wait(50)
  except subprocess.TimeoutExpired: p.kill(); o['killed']=1
  o['cacheKB']=int(subprocess.run(['du','-sk',bd+'/.orcad-compile-cache'],capture_output=True,text=True).stdout.split()[0] or 0)
  print(json.dumps(o),flush=True)
for v in('min','cut'): prep(v)
for i in range(int(sys.argv[1])):
  for v in (('min','cut') if i%2==0 else ('cut','min')): run(v)
