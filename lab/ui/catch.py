# root: puts the next Bun server of the lab container into a frozen or a very slow cgroup, right after it starts
import os, sys, time
mode, old = sys.argv[1], sys.argv[2]; g = '/sys/fs/cgroup/lab-' + mode; os.makedirs(g, exist_ok=True)
if mode == 'freeze': open(g + '/cgroup.freeze', 'w').write('1')
else: open(g + '/cpu.max', 'w').write('2000 1000000')
print('ready', flush=True); end = time.time() + 240
while time.time() < end:
    for p in os.listdir('/proc'):
        if not p.isdigit() or p == old: continue
        try:
            if not os.readlink(f'/proc/{p}/exe').endswith('/orcad'): continue
            c = open(f'/proc/{p}/cmdline').read().split('\0')
        except OSError: continue
        if '--bind' in c and 'daemon-entry' not in ' '.join(c):
            open(g + '/cgroup.procs', 'w').write(p); print('caught', p, flush=True); sys.exit()
    time.sleep(.002)
