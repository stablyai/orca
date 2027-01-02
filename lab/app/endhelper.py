"""endhelper.py LOG PID: end our own test helper with SIGBUS as soon as LOG says that the sessions are exported."""
import os, signal, sys, time
f = open(sys.argv[1]); f.seek(0, 2); end = time.time() + 60; old = ''
while time.time() < end:
    old += f.read()
    if 'handover-exported' in old:
        for p in sys.argv[2:]: os.kill(int(p), signal.SIGBUS)
        print('ended', sys.argv[2:], time.time()); break
    time.sleep(0.0005)
