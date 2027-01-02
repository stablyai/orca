"""cold.py PID SECONDS (root): take the pages of PID's program that were not used for SECONDS out of memory, as a full PC does first."""
import ctypes, os, random, struct, sys, time
pid, secs = int(sys.argv[1]), float(sys.argv[2]); P = 4096
vmas = []
for l in open(f'/proc/{pid}/maps'):
    f = l.split()
    if len(f) > 5 and 'orca-terminal-host' in l and 'w' not in f[1]:
        a, b = (int(x, 16) for x in f[0].split('-')); vmas.append((a, b))
def pfns():
    o = {}
    with open(f'/proc/{pid}/pagemap', 'rb') as m:
        for a, b in vmas:
            m.seek(a // P * 8)
            for i in range((b - a) // P):
                v = struct.unpack('Q', m.read(8))[0]
                if v >> 63: o[a + i * P] = v & ((1 << 55) - 1)
    return o
before = pfns(); idle = '/sys/kernel/mm/page_idle/bitmap'
with open(idle, 'r+b', buffering=0) as f:
    for n in {p // 64 for p in before.values()}:
        bits = sum(1 << (p % 64) for p in before.values() if p // 64 == n)
        f.seek(n * 8); f.write(struct.pack('Q', bits))
time.sleep(secs)
cold = []
with open(idle, 'rb', buffering=0) as f:
    for a, p in before.items():
        f.seek(p // 64 * 8)
        if struct.unpack('Q', f.read(8))[0] >> (p % 64) & 1: cold.append(a)
unused, part = len(cold), float(sys.argv[3]) if len(sys.argv) > 3 else 1
cold = [a for a in cold if random.random() < part]
libc = ctypes.CDLL(None, use_errno=True)
class IO(ctypes.Structure): _fields_ = [('b', ctypes.c_void_p), ('n', ctypes.c_size_t)]
fd = os.pidfd_open(pid); bad = 0
for a in cold:
    if libc.syscall(440, fd, ctypes.byref(IO(a, P)), ctypes.c_size_t(1), 21, 0) < 0: bad += 1; err = os.strerror(ctypes.get_errno())
after = pfns()
print(f'mapped {len(before)} pages, unused for {secs:.0f} s {unused}, taken out {len(cold)}, mapped afterwards {len(after)}' + (f', refused {bad}: {err}' if bad else ''))
