"""hold.py PID: keep every page of PID's program in memory, locked, until PID ends. Must run while its file can still be read."""
import ctypes, os, sys, time
pid = sys.argv[1]
f = os.open(f'/proc/{pid}/exe', os.O_RDONLY); n = os.fstat(f).st_size
libc = ctypes.CDLL(None, use_errno=True); libc.mmap.restype = ctypes.c_void_p
libc.mmap.argtypes = [ctypes.c_void_p, ctypes.c_size_t, ctypes.c_int, ctypes.c_int, ctypes.c_int, ctypes.c_long]
libc.mlock.argtypes = [ctypes.c_void_p, ctypes.c_size_t]
a = libc.mmap(None, n, 1, 2, f, 0); r = libc.mlock(a, n)
print('held', n, 'locked' if r == 0 else os.strerror(ctypes.get_errno()), flush=True)
while os.path.exists(f'/proc/{pid}'): time.sleep(1)
