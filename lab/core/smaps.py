"""Memory of every Orca process, split into what is its own and what the kernel can drop. Run as root: renderers are closed to others."""
import json, os, re, sys
F = ('Rss', 'Pss', 'Pss_Dirty', 'Anonymous', 'Private_Clean', 'Private_Dirty', 'Shared_Clean', 'Shared_Dirty', 'Swap', 'SwapPss')
root = sys.argv[1]
out = []
for p in filter(str.isdigit, os.listdir('/proc')):
    try:
        exe = os.readlink(f'/proc/{p}/exe')
        cmd = open(f'/proc/{p}/cmdline', 'rb').read().replace(b'\0', b' ').decode(errors='replace')
        st = open(f'/proc/{p}/stat').read().rsplit(') ', 1)[1].split()
        g = {k: dict.fromkeys(F, 0) for k in ('own', 'program', 'files')}
        maps = {}
        if exe.startswith(root):
            c = d = None
            for l in open(f'/proc/{p}/smaps', errors='replace'):
                m = re.match(r'[0-9a-f]+-[0-9a-f]+ \S+ \S+ \S+ (\d+)\s*(.*)', l)
                if m:
                    c = g['program' if m[2] == exe else 'files' if m[1] != '0' else 'own']
                    if m[1] != '0':
                        d = maps.setdefault(('program' if m[2] == exe else os.path.basename(m[2])) + ' ' + l.split()[1], [0, 0, 0])
                    else:
                        d = None
                    continue
                k, _, v = l.partition(':')
                if k in F:
                    c[k] += int(v.split()[0])
                    if d is not None and k in ('Rss', 'Pss', 'Pss_Dirty'):
                        d[('Rss', 'Pss', 'Pss_Dirty').index(k)] += int(v.split()[0])
        out.append(dict(pid=int(p), ppid=int(st[1]), ticks=int(st[11]) + int(st[12]), exe=exe, cmd=cmd[:300], maps=maps, **g))
    except (OSError, ProcessLookupError, IndexError):
        pass
print(json.dumps(out))
