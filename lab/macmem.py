"""macmem.py PID...: exact resident size and physical footprint in MB, from proc_pid_rusage (own processes need no root)."""
import ctypes,json,os,struct,sys
lib=ctypes.CDLL('/usr/lib/libproc.dylib',use_errno=True)
def one(pid):
    b=ctypes.create_string_buffer(1024)
    if lib.proc_pid_rusage(int(pid),4,b)!=0: raise OSError(ctypes.get_errno(),f'proc_pid_rusage {pid}')
    # rusage_info_v4: uuid[16], user, system, idle wakeups, interrupt wakeups, pageins, wired, resident, footprint
    r,f=struct.unpack_from('<QQ',b,64); return {'rss':r/2**20,'foot':f/2**20}
print(json.dumps({p:one(p) for p in sys.argv[1:]}))
