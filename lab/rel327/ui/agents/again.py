#!/usr/bin/env python3
# Starts the server again as it ran before, from what was noted in /tmp/again, and lets it live on by itself.
import os
D = '/tmp/again/'
text = lambda n: open(D + n).read().strip().removesuffix(' (deleted)')
args = [a.decode() for a in open(D + 'cmdline', 'rb').read().split(b'\0')[:-1]]
env = dict(e.decode(errors='surrogateescape').split('=', 1) for e in open(D + 'environ', 'rb').read().split(b'\0') if b'=' in e)
if os.fork(): os._exit(0)
os.setsid()
if os.fork(): os._exit(0)
os.chdir(text('cwd'))
o = os.open('/tmp/again/out.log', os.O_CREAT | os.O_WRONLY, 0o600)
os.dup2(os.open('/dev/null', os.O_RDONLY), 0); os.dup2(o, 1); os.dup2(o, 2)
os.closerange(3, 256)
os.execve(text('exe'), args, env)
