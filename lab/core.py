"""core.py FILE OUT: one byte per page, 1 = in the page cache (own files only)"""
import ctypes,mmap,os,sys
f=os.open(sys.argv[1],os.O_RDONLY); n=os.fstat(f).st_size; c=ctypes.CDLL(None,use_errno=True); c.mmap.restype=ctypes.c_void_p; c.mmap.argtypes=[ctypes.c_void_p,ctypes.c_size_t]+[ctypes.c_int]*3+[ctypes.c_long]
p=c.mmap(None,n,1,1,f,0); v=(ctypes.c_ubyte*((n+4095)//4096))(); c.mincore(ctypes.c_void_p(p),ctypes.c_size_t(n),v); open(sys.argv[2],'wb').write(bytes(x&1 for x in v))
