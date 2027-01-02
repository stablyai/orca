"""reads.py TRACE DIR PROGRAM RESULT: page-cache fills of files under DIR while the daemon started, by file, and by section of PROGRAM."""
import collections, json, os, re, subprocess, sys
trace, root, prog, res = sys.argv[1:]
ino = {}
for d, _, fs in os.walk(root):
    for f in fs:
        p = os.path.join(d, f)
        if not os.path.islink(p): ino.setdefault(os.stat(p).st_ino, p)
sec = []
for l in subprocess.check_output(['readelf', '-SW', prog], text=True).splitlines():
    m = re.match(r'\s*\[\s*\d+\]\s+(\S+)\s+(\S+)\s+\w+\s+(\w+)\s+(\w+)', l)
    if m and m[2] != 'NOBITS': sec.append((int(m[3], 16), int(m[4], 16), m[1]))
where = lambda o: next((n for a, s, n in sec if a <= o < a + s), 'headers')
pages, runs, last, t0, when = collections.Counter(), collections.Counter(), {}, None, []
for l in open(trace, errors='replace'):
    m = re.search(r'\s(\d+\.\d+): mm_filemap_add_to_page_cache: dev \S+ ino ([0-9a-f]+) pfn=\S+ ofs=(\d+)(?: order=(\d+))?', l)
    if not m: continue
    p = ino.get(int(m[2], 16))
    if not p: continue
    t, o, n = float(m[1]), int(m[3]), 1 << int(m[4] or 0)
    t0 = t0 or t
    k = where(o) if p == prog else os.path.relpath(p, root)
    pages[k] += n
    if last.get(p) != o: runs[k] += 1
    last[p] = o + n * 4096
    when.append((t - t0, k, n))
r = json.load(open(res))
print('ready ms', r['readyMs'], 'major faults', r['faults']['maj'], 'program', r['real'])
print(f'{"MB":>7} {"pieces":>6}  file, or section of the program')
for k, n in pages.most_common(25): print(f'{n/256:7.2f} {runs[k]:6}  {k}')
print(f'{sum(pages.values())/256:7.2f} {sum(runs.values()):6}  all; last read after {when[-1][0] if when else 0:.2f} s')
