"""need.py PROGRAM NEED.json TRACE STRACE|-: what a cold start reads of PROGRAM against the pages it touched; the compiled program split in code and data, inside and outside Bun's own read-ahead."""
import json, os, re, struct, sys
prog, need, trace, st = sys.argv[1:]; P = 4096; MB = 256
b = open(prog, 'rb'); h = b.read(4096); ph, = struct.unpack_from('<Q', h, 32); n, = struct.unpack_from('<H', h, 56)
L = [struct.unpack_from('<IIQQQQQQ', h, ph + 56 * i) for i in range(n)]; L = [(s[2], s[3], s[5], s[1]) for s in L if s[0] == 1]
code = [i for i, s in enumerate(L) if s[3] & 1]; w = next((i for i, s in enumerate(L) if s[3] & 2), len(L))
def part(o):
    for i, (off, _, size, fl) in enumerate(L):
        if off <= o < off + size: return ('program ' if i > w else 'Bun ') + ('code' if fl & 1 else 'data')
    return 'rest'
N = {p for p, *_ in json.load(open(need))} if isinstance(json.load(open(need))[0], list) else set(json.load(open(need)))
ino = os.stat(prog).st_ino; R = {}; seq = []; last = None
for l in open(trace, errors='replace'):
    m = re.search(r'mm_filemap_add_to_page_cache: dev \S+ ino ([0-9a-f]+) pfn=\S+ ofs=(\d+)(?: order=(\d+))?', l)
    if not m or int(m[1], 16) != ino: continue
    o, k = int(m[2]) // P, 1 << int(m[3] or 0)
    if o != last: seq.append(o)
    last = o + k
    for q in range(o, o + k): R[q] = len(seq)
W = set()
if st != '-':
    for l in open(st, errors='replace'):
        m = re.search(r'madvise\((0x\w+), (\d+), MADV_WILLNEED', l)
        if not m: continue
        a, k = int(m[1], 16), int(m[2])
        for off, va, size, _ in L:
            if va <= a < va + size: W.update(range((a - va + off) // P, (a - va + off + k + P - 1) // P))
print(f'{"part":14} {"read":>6} {"needed":>6} {"pieces":>6} | read ahead by Bun: {"MB":>6} {"needed":>6} | rest: {"read":>6} {"needed":>6} {"pieces":>6}')
parts = ['program code', 'program data', 'Bun code', 'Bun data', 'rest']
for k in parts + ['all']:
    S = lambda X: {p for p in X if k == 'all' or part(p * P) == k}
    r, nd, wn = S(R), S(N), S(W); q = [p for p in seq if k == 'all' or part(p * P) == k]
    print(f'{k:14} {len(r)/MB:6.1f} {len(nd)/MB:6.1f} {len(q):6} | {len(wn)/MB:25.1f} {len(wn & nd)/MB:6.1f} | {len(r - wn)/MB:12.1f} {len(nd - wn)/MB:6.1f} {sum(p not in W for p in q):6}')
