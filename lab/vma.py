"""One process's memory by kind of mapping. Root, because renderers are closed to others. vma.py PID"""
import collections, json, re, sys
F = ('Rss', 'Pss', 'Anonymous', 'AnonHugePages', 'LazyFree', 'Swap')
pid, by, big, c = sys.argv[1], collections.defaultdict(collections.Counter), [], None
for l in open(f'/proc/{pid}/smaps', errors='replace'):
    m = re.match(r'([0-9a-f]+)-([0-9a-f]+) (\S+) \S+ (\S+) (\d+)\s*(.*)', l)
    if m:
        lo, hi, perm, _, ino, name = m.groups()
        kind = name if name.startswith('[') else 'shm' if name.startswith(('/dev/shm', '/memfd', '/tmp/.org')) or 'deleted' in name else 'file' if ino != '0' else 'plain'
        c = dict(at=lo, size=(int(hi, 16) - int(lo, 16)) // 1024, perm=perm, kind=kind, **dict.fromkeys(F, 0))
        big.append(c); continue
    k, _, v = l.partition(':')
    if k in F: c[k] = int(v.split()[0])
for v in big:
    for f in F: by[v['kind']][f] += v[f]
    by[v['kind']]['n'] += 1
tot = {f: sum(v[f] for v in big) for f in F}
print(json.dumps(dict(total=tot, kinds=by, big=sorted((v for v in big if v['Pss'] > 1024), key=lambda v: -v['Pss'])[:60])))
