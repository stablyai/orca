import errno, fcntl, os, pty, select, signal, sys, termios, time
TIOCSIG = 0x2000745f if sys.platform == 'darwin' else 0x40045436
def run(way):
    pid, fd = pty.fork()
    if pid == 0:
        signal.signal(signal.SIGINT, signal.SIG_DFL)
        os.execve('/bin/bash', ['bash', '--noprofile', '--norc', '-i'], {'PS1': '@@P> ', 'PATH': '/usr/bin:/bin', 'TERM': 'dumb'})
    os.set_blocking(fd, False); out = b''
    def read(s):
        b = b''; e = time.monotonic() + s
        while time.monotonic() < e:
            if select.select([fd], [], [], .05)[0]:
                try: b = (b + os.read(fd, 65536))[-200000:]
                except OSError: pass
        return b
    read(.5); os.write(fd, b'sleep 100\r'); read(.4)
    n = 0
    for _ in range(400):
        try: n += os.write(fd, b'echo RAN_IT____\r')
        except BlockingIOError: read(.01)
    read(.2); isig = bool(termios.tcgetattr(fd)[3] & termios.ISIG); vintr = termios.tcgetattr(fd)[6][termios.VINTR]
    try: os.write(fd, b'\x03'); wrote = 1
    except BlockingIOError: wrote = 0
    a = read(.5); stopped = b'@@P> ' in a
    if 'flush' in way:
        s = os.open(os.ptsname(fd), os.O_RDWR | os.O_NOCTTY); termios.tcflush(s, termios.TCIFLUSH); os.close(s)
    if 'sig' in way: fcntl.ioctl(fd, TIOCSIG, signal.SIGINT)
    b = read(1.5); print(way, 'typed', n, 'ISIG seen from our side', isig, vintr, 'plain Ctrl+C taken', wrote, 'stopped', stopped, '| then prompt', b'@@P> ' in b, 'pasted commands that ran', b.count(b'\nRAN_IT____'), flush=True)
    os.kill(pid, 9); os.close(fd); os.waitpid(pid, 0)
for w in ('sig', 'flush+sig', 'none'): run(w)
