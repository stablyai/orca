import json, os, re, sys
want = re.compile(sys.argv[1] if len(sys.argv) > 1 else '.')
F = ('Rss', 'Pss', 'Anonymous', 'Private_Clean', 'Private_Dirty', 'Shared_Clean', 'Shared_Dirty', 'Swap')
out = []
for p in filter(str.isdigit, os.listdir('/proc')):
    try:
        exe = os.readlink(f'/proc/{p}/exe'); cmd = open(f'/proc/{p}/cmdline', 'rb').read().replace(b'\0', b' ').decode(errors='replace')[:400]
        if int(p) == os.getpid() or not want.search(exe + ' ' + cmd): continue
        g = {k: dict.fromkeys(F, 0) for k in ('own', 'program', 'files')}; c = None; ids = set()
        for l in open(f'/proc/{p}/smaps', errors='replace'):
            m = re.match(r'[0-9a-f]+-[0-9a-f]+ \S+ \S+ (?P<dev>\S+) (\d+)\s*(.*)', l)
            if m and m[3] == exe: ids.add(m['dev'] + ':' + m[2])
            if m: c = g['program' if m[3] == exe else 'files' if m[2] != '0' else 'own']; continue
            k, _, v = l.partition(':')
            if k in F: c[k] += int(v.split()[0])
        env = [e.decode(errors='replace') for e in open(f'/proc/{p}/environ', 'rb').read().split(b'\0') if re.match(rb'GLIBC_TUNABLES|ORCA_HOST_MALLOC|MALLOC_|NODE_OPTIONS|NODE_COMPILE|BUN_', e)]
        out.append(dict(env=env, pid=int(p), ppid=int(open(f'/proc/{p}/stat').read().rsplit(') ', 1)[1].split()[1]), exe=exe, cmd=cmd[:200], file=sorted(ids), **g))
    except (OSError, ProcessLookupError): pass
cg = {}
for n in ('memory.current', 'memory.swap.current', 'memory.stat', 'memory.events', 'memory.pressure'):
    try: cg[n] = open('/sys/fs/cgroup/' + n).read().strip()
    except OSError: pass
print(json.dumps(dict(procs=out, cg=cg)))
