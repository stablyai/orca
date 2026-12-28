"""LAB ONLY. bare.py <flood binary>: a bare pty, no Orca and no node-pty. How much unread input is enough, and what still stops the program."""
import errno, fcntl, os, pty, select, signal, struct, sys, termios, time, collections
FLOOD = sys.argv[1]; MAC = sys.platform == 'darwin'; TIOCSIG = 0x2000745f if MAC else 0x40045436
# The program part 1 used for its `late` case.
PY = '''import os, threading, time
def flood():
    while True: os.write(1, b"1234567890123456789\\n" * 50)
threading.Thread(target=flood, daemon=True).start()
time.sleep(1)
while os.read(0, 65536): pass
time.sleep(60)
'''
class T:
    def __init__(s, *args):
        s.pid, s.fd = pty.fork()
        if s.pid == 0:
            for g in (signal.SIGINT, signal.SIGQUIT): signal.signal(g, signal.SIG_DFL)
            if args[0] == 'python': os.execv('/usr/bin/python3', ['python3', '-S', '-c', PY])
            os.execv(FLOOD, [FLOOD, *args])
        s.name = os.ptsname(s.fd) if hasattr(os, 'ptsname') else os.readlink(f'/proc/{s.pid}/fd/0')
        os.set_blocking(s.fd, False); s.read(.15)
    def read(s, secs):
        n = 0; end = time.monotonic() + secs
        while (left := end - time.monotonic()) > 0:
            if select.select([s.fd], [], [], left)[0]:
                try: n += len(os.read(s.fd, 65536))
                except BlockingIOError: pass
                except OSError: return n
        return n
    def write(s, b):
        try: return os.write(s.fd, b)
        except BlockingIOError: return 0
    def dead(s, secs=.4):
        end = time.monotonic() + secs
        while time.monotonic() < end:
            s.read(.01)
            p, st = os.waitpid(s.pid, os.WNOHANG)
            if p: s.pid = 0; return os.WTERMSIG(st) if os.WIFSIGNALED(st) else f'exit {st}'
        return False
    def close(s):
        if s.pid: os.kill(s.pid, signal.SIGKILL); s.dead(3)
        os.close(s.fd)
def fill(t, n, line):
    unit = b'a' * 15 + (b'\n' if line else b'a'); data = (unit * (n // 16 + 1))[:n]
    if line and n: data = data[:-1] + b'\n'
    done = 0; misses = 0
    while done < n and misses < 5:
        k = t.write(data[done:done + 256]); done += k; misses = 0 if k else misses + 1; t.read(.002)
    t.read(.03); return done
def trial(mode, line, n):
    t = T('never', mode); took = fill(t, n, line); w = t.write(b'\x03'); d = t.dead(); t.close(); return took, w, d
for mode, line in (('canon', True), ('canon', False), ('cbreak', False)):
    name = f"{'normal line mode' if mode == 'canon' else 'key-by-key mode'}, {'lines' if line else 'no Enter'}"
    top = trial(mode, line, 100000); print(f'{name}: 100000 bytes offered, {top[0]} taken; then Ctrl+C taken {top[1]}, program ended {top[2]}', flush=True)
    if top[2]: continue
    lo, hi = 0, 100000
    while hi - lo > 1:
        mid = (lo + hi) // 2
        if trial(mode, line, mid)[2]: lo = mid
        else: hi = mid
    c = collections.Counter(bool(trial(mode, line, n)[2]) for n in [lo] * 10); e = collections.Counter(bool(trial(mode, line, n)[2]) for n in [hi] * 10)
    a = trial(mode, line, hi)
    print(f'   Ctrl+C still works with {lo} unread bytes ({c[True]}/10), not with {hi} ({e[True]}/10); there the byte was {"taken" if a[1] else "refused"}', flush=True)
def ways(mode, line):
    def flush(t):
        f = os.open(t.name, os.O_RDWR | os.O_NOCTTY); termios.tcflush(f, termios.TCIFLUSH); os.close(f)
    W = {'signal through the terminal (TIOCSIG)': lambda t: fcntl.ioctl(t.fd, TIOCSIG, signal.SIGINT if not MAC else struct.pack('i', signal.SIGINT)),
         'throw away the input, then Ctrl+C': lambda t: (flush(t), t.write(b'\x03')), 'signal to the foreground group': lambda t: os.killpg(os.tcgetpgrp(t.fd), signal.SIGINT)}
    for k, f in W.items():
        n = 0; err = None
        for _ in range(20):
            t = T('never', mode); fill(t, 100000, line); t.write(b'\x03')
            assert not t.dead(.1)
            try: f(t)
            except OSError as e: err = errno.errorcode[e.errno]
            n += t.dead() == signal.SIGINT; t.close()
        print(f'full, {mode}: {k}: stopped {n}/20 {err or ""}', flush=True)
ways('canon', True); ways('cbreak', False)
# The program reads late: is an accepted Ctrl+C ever without effect?
for args in (('late', 'canon'), ('python',)):
    lost = 0; N = 300
    for i in range(N):
        t = T(*args); fill(t, 100000, True); end = time.monotonic() + 3; w = 0
        while not w and time.monotonic() < end: w = t.write(b'\x03'); t.read(.001)
        d = t.dead(2)
        if not d: lost += 1; print('late: accepted', w, 'without effect; a second one:', t.write(b'\x03'), t.dead(1), flush=True)
        t.close()
    print(f'late reader, {args[0]}: {N} presses, {lost} without effect', flush=True)
