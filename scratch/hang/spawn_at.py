"""Starts `sleep` under one wanted process number, as another user: spawn_at.py <pid> <uid> <gid> <seconds>. Root only.
clone3 with set_tid gives exactly that number or EEXIST. Nobody else is steered to it, unlike with ns_last_pid."""
import ctypes, errno, os, signal, sys, time

pid, uid, gid, limit = (int(a) for a in sys.argv[1:])
# PyDLL keeps the interpreter's lock, so the child can go on in Python.
libc = ctypes.PyDLL(None, use_errno=True)
wanted = (ctypes.c_int * 1)(pid)
# struct clone_args up to set_tid_size: exit_signal is the fifth field, then stack, stack_size, tls, set_tid, set_tid_size.
args = (ctypes.c_uint64 * 10)(0, 0, 0, 0, signal.SIGCHLD, 0, 0, 0, ctypes.addressof(wanted), 1)

def holder():
    try:
        status = dict(line.split(':\t', 1) for line in open(f'/proc/{pid}/status').read().splitlines() if ':\t' in line)
        return f"{status['Name']} {status['State']} of {status['Tgid']}"
    except OSError: return None

end, taken, seen = time.time() + limit, 0, None
while True:
    at = time.time()
    child = libc.syscall(435, args, ctypes.sizeof(args))
    if child == 0:
        if uid: os.setgroups([])
        os.setgid(gid); os.setuid(uid)
        os.execvp('sleep', ['sleep', '9000'])
    if child > 0: break
    if ctypes.get_errno() != errno.EEXIST: sys.exit(f'clone3: {os.strerror(ctypes.get_errno())}')
    taken, seen = taken + 1, holder() or seen
    if time.time() > end:
        print(0, at, taken, seen, flush=True); sys.exit(1)
    time.sleep(0.005)
while open(f'/proc/{child}/comm').read() != 'sleep\n': time.sleep(0.001)
print(child, at, taken, seen, flush=True)
os.waitpid(child, 0)
