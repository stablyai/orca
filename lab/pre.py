"""pre.py FILE RANGES|all: read these parts of FILE in pieces of up to 1 MB, in file order."""
import os, sys
f = os.open(sys.argv[1], os.O_RDONLY); L = os.fstat(f).st_size
rs = [(0, L)] if sys.argv[2] == 'all' else [tuple(map(int, l.split())) for l in open(sys.argv[2])]
for a, b in rs:
    while a < b: n = len(os.pread(f, min(1 << 20, b - a), a)); a += n or b
