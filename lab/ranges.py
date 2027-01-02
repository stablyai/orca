"""ranges.py TRACE PROGRAM: byte ranges of PROGRAM read into memory, joined over gaps up to 256 KB."""
import os, re, sys
ino = os.stat(sys.argv[2]).st_ino; P = set()
for l in open(sys.argv[1], errors='replace'):
    m = re.search(r'mm_filemap_add_to_page_cache: dev \S+ ino ([0-9a-f]+) pfn=\S+ ofs=(\d+)(?: order=(\d+))?', l)
    if m and int(m[1], 16) == ino: P.update(range(int(m[2]) // 4096, int(m[2]) // 4096 + (1 << int(m[3] or 0))))
R = []
for p in sorted(P):
    if R and p * 4096 - R[-1][1] <= 262144: R[-1][1] = p * 4096 + 4096
    else: R.append([p * 4096, p * 4096 + 4096])
L = os.path.getsize(sys.argv[2])
for a, b in R: print(a, min(b, L))
