"""LAB ONLY. raw.py <seconds> <out.jsonl> <mode>: one bash on a bare pty, no Orca. mode fast reads at once, slow reads late.
Types `yes`, waits, sends Ctrl+C, wants the prompt back. A press ignored for 10 s is recorded with who owned the terminal."""
import fcntl, json, os, pty, random, re, select, signal, struct, subprocess, sys, termios, time

SECONDS, OUT, MODE = float(sys.argv[1]), sys.argv[2], sys.argv[3]
SHELL = os.environ.get('LAB_SHELL', '/bin/bash')
PROMPT = b'@@P> '
random.seed(int(os.environ.get('SEED', '1')) * 1000 + os.getpid() % 1000)


def put(**row):
    with open(OUT, 'a') as f:
        f.write(json.dumps({'mode': MODE, 't': round(time.time(), 3), **row}) + '\n')


class Shell:
    def __init__(self):
        self.pid, self.fd = pty.fork()
        if self.pid == 0:
            # A script's `&` starts this with Ctrl+C ignored, and `yes` would inherit that.
            for sig in (signal.SIGINT, signal.SIGQUIT):
                signal.signal(sig, signal.SIG_DFL)
            os.environ.update(PS1='@@P> ', TERM='xterm-256color', BASH_SILENCE_DEPRECATION_WARNING='1', PATH='/usr/bin:/bin')
            os.execv(SHELL, [SHELL, '--noprofile', '--norc', '-i'])
        fcntl.ioctl(self.fd, termios.TIOCSWINSZ, struct.pack('HHHH', 40, 120, 0, 0))
        os.set_blocking(self.fd, False)
        self.total = 0
        self.tail = b''
        if not self.until(PROMPT, 20):
            raise SystemExit('no first prompt')

    def read(self, wait):
        if not select.select([self.fd], [], [], wait)[0]:
            return
        if MODE == 'slow':
            time.sleep(random.random() * 0.004)
        try:
            data = os.read(self.fd, 65536)
        except BlockingIOError:
            return
        self.total += len(data)
        self.tail = (self.tail + data)[-200 - len(data):]

    def until(self, needle, seconds):
        end = time.monotonic() + seconds
        self.tail = b''
        while time.monotonic() < end:
            self.read(min(0.2, max(0, end - time.monotonic())))
            if needle in self.tail:
                return True
        return False

    def drain(self, seconds):
        end = time.monotonic() + seconds
        while time.monotonic() < end:
            self.read(max(0, end - time.monotonic()))

    def write(self, data):
        while data:
            try:
                data = data[os.write(self.fd, data):]
            except BlockingIOError:
                self.read(0.01)

    def group(self):
        try:
            return os.tcgetpgrp(self.fd)
        except OSError as e:
            return f'error {e.errno}'

    def look(self):
        tty = os.ptsname(self.fd) if hasattr(os, 'ptsname') else None
        ps = subprocess.run(['ps', '-axo', 'pid,ppid,pgid,tpgid,stat,tty,command'], capture_output=True, text=True).stdout.split('\n')
        me = str(self.pid)
        rows = [l for l in ps if me in l.split()[:4]]
        flags = termios.tcgetattr(self.fd)
        masks = subprocess.run(['ps', '-o', 'pid,pending,blocked,sigignore,sigcatch' if sys.platform == 'darwin' else 'pid,pending,blocked,ignored,caught', '-p', ','.join({l.split()[0] for l in rows} or {me})], capture_output=True, text=True)
        return {'shell': self.pid, 'group': self.group(), 'tty': tty, 'ps': rows, 'masks': (masks.stdout + masks.stderr).split('\n'),
                'iflag': flags[0], 'oflag': flags[1], 'lflag': flags[3], 'isig': bool(flags[3] & termios.ISIG),
                'icanon': bool(flags[3] & termios.ICANON), 'intr': list(flags[6][termios.VINTR]) if isinstance(flags[6][termios.VINTR], bytes) else flags[6][termios.VINTR], 'bytes': self.total}

    def close(self):
        os.kill(self.pid, signal.SIGHUP)
        os.close(self.fd)
        os.waitpid(self.pid, 0)


def ignored(s, before):
    seen = {'before': before, 'after10s': s.look()}
    for name in ('secondPress', 'thirdPress'):
        s.write(b'\x03')
        if s.until(PROMPT, 5):
            put(ev='ignored', stoppedBy=name, **seen)
            return
    yes = [int(l.split()[0]) for l in seen['after10s']['ps'] if re.search(r'\byes 123', l)]
    seen['later'] = s.look()
    for pid in yes[:1]:
        os.kill(pid, signal.SIGINT)
    put(ev='ignored', stoppedBy='signal to the program' if yes and s.until(PROMPT, 5) else None, **seen)


started, n, lost, slowest = time.monotonic(), 0, 0, 0.0
put(ev='start', shell=subprocess.run([SHELL, '--version'], capture_output=True, text=True).stdout.split('\n')[0])
while time.monotonic() - started < SECONDS:
    s = Shell()
    for _ in range(90):
        s.write(b'yes 1234567890123456789\r')
        s.drain(0.05 + random.random() * 0.25)
        before = {'group': s.group(), 'bytes': s.total}
        t = time.monotonic()
        s.write(b'\x03')
        n += 1
        if s.until(PROMPT, 10):
            slowest = max(slowest, time.monotonic() - t)
        else:
            lost += 1
            ignored(s, before)
            break
        # Where the shell owned the terminal although `yes` was running, Ctrl+C can not reach `yes`.
        if before['group'] == s.pid:
            put(ev='shell-owned', press=n)
        s.drain(0.03 + random.random() * 0.1)
    s.close()
    if n == lost == 3:
        put(ev='end', presses=n, ignored=lost, broken=True)
        raise SystemExit('no press works at all: the loop is at fault')
    if n % 900 < 90:
        put(ev='progress', presses=n, ignored=lost, slowestMs=round(slowest * 1000, 1))
put(ev='end', presses=n, ignored=lost, slowestMs=round(slowest * 1000, 1))
