# flood.py <sock> <MB/s> <secs>: numbered 100-char lines
import socket,sys,time,os
p,rate,secs=sys.argv[1],float(sys.argv[2])*1e6,float(sys.argv[3])
srv=socket.socket(socket.AF_UNIX);srv.bind(p);srv.listen(1);print('ready',flush=True);s,_=srv.accept();sys.stdin.readline()
t=time.time();n=0;sent=0;pad=b' '+b'the quick brown fox jumps over the lazy dog'*2;pad=pad[:81]
while time.time()-t<secs:
  k=max(1,min(160,int((rate*(time.time()-t+0.004)-sent)/93)))
  b=b''.join(b'n%09d'%(n+i)+pad+b'\r\n' for i in range(k));s.sendall(b);n+=k;sent+=len(b);d=sent/rate-(time.time()-t)
  if d>0.001:time.sleep(min(d,0.004))
s.close();print(n-1,sent,flush=True)
