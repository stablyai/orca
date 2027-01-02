"""cached.py FILE: MB of FILE in the page cache, by mincore, without reading it."""
import ctypes,json,mmap,os,sys
f=os.open(sys.argv[1],os.O_RDONLY); n=os.fstat(f).st_size
libc=ctypes.CDLL(None,use_errno=True); libc.mmap.restype=ctypes.c_void_p; libc.mmap.argtypes=[ctypes.c_void_p,ctypes.c_size_t,ctypes.c_int,ctypes.c_int,ctypes.c_int,ctypes.c_long]
a=libc.mmap(None,n,1,1,f,0); p=mmap.PAGESIZE; v=(ctypes.c_ubyte*((n+p-1)//p))()
assert libc.mincore(ctypes.c_void_p(a),ctypes.c_size_t(n),v)==0
print(json.dumps(round(sum(x&1 for x in v)*p/2**20,1)))
