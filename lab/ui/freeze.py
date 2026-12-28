# Stops the new Bun server (SIGSTOP) as soon as the host's record names it.
import json, os, signal, time
R = '/home/tester/.orca-remote/'
def active():
    try: return json.load(open(R + 'orcad-active.json')).get('active')
    except (OSError, ValueError): return None
was = active()
while active() in (was, None): time.sleep(0.005)
now = active()
for d in os.listdir('/proc'):
    if d.isdigit():
        try: c = open('/proc/%s/cmdline' % d).read().split('\0')
        except OSError: continue
        if c[0].endswith('/orcad') and now in c[0] and '--port' in c:
            os.kill(int(d), signal.SIGSTOP); open('/tmp/frozen.txt', 'w').write('%.3f %s %s' % (time.time(), d, now))
