# Time marks for one connect, test side only. host: processes, port 6800, activation files, server logs. file: lines as they arrive.
import glob, os, sys, time
mode, out = sys.argv[1], open(sys.argv[2], 'w', buffering=1)
say = lambda *a: out.write('%.3f %s\n' % (time.time(), ' '.join(map(str, a))))
pos, held = {}, {}
def tail(f, first=False):
    try:
        size = os.path.getsize(f)
        if f not in pos: pos[f] = size if first else 0
        if size < pos[f]: pos[f] = 0
        if size == pos[f]: return
        with open(f, 'rb') as h:
            h.seek(pos[f]); data = h.read(size - pos[f])
        pos[f] = size
        for l in data.decode('utf8', 'replace').splitlines(): say('LOG', f.split('/')[-2][-12:] + '/' + os.path.basename(f), l[:400])
    except OSError: pass
if mode == 'file':
    while True:
        tail(sys.argv[3], True); time.sleep(0.02)
ROOT = '/home/tester/.orca-remote'
seen, port, files, first, me = {}, None, None, True, os.getpid()
def listening():
    for f in ('/proc/net/tcp', '/proc/net/tcp6'):
        for l in open(f):
            p = l.split()
            if len(p) > 3 and p[1].endswith(':1A90') and p[3] == '0A': return True
    return False
while True:
    now = {}
    for d in os.listdir('/proc'):
        if not d.isdigit() or int(d) == me: continue
        if d in seen: 
            try:
                st = open('/proc/%s/stat' % d).read(); s = st[st.rindex(')') + 2]
            except (OSError, ValueError): continue
            if s in 'ZX': continue
            now[d] = seen[d]; continue
        try: c = open('/proc/%s/cmdline' % d, 'rb').read().replace(b'\0', b' ').decode('utf8', 'replace').strip()
        except OSError: continue
        if c: now[d] = ' '.join(c.split())
    for d in now.keys() - seen.keys(): say('HAS' if first else 'START', d, now[d][:700])
    for d in seen.keys() - now.keys(): say('END', d, seen[d][:120])
    seen, first = now, False
    p = listening()
    if p != port:
        if port and not p: open('/tmp/closed', 'w').close()
        port = p; say('PORT', 'open' if p else 'closed')
    f = sorted(x for g in ('.orcad-activation*', '.orcad-activation*/*', '.orcad-activation*/.*', 'orcad-active.json', 'orcad-runtime-fallback.json') for x in glob.glob(ROOT + '/' + g))
    f = [x[len(ROOT) + 1:] + '@' + str(int(os.path.getmtime(x) * 1000) % 1000000) if os.path.exists(x) else x for x in f]
    if f != files: files = f; say('FILES', *f)
    for l in glob.glob(ROOT + '/orcad-*/orcad*.log'): tail(l, len(pos) < 1)
    time.sleep(0.03)
