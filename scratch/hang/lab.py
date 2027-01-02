"""Shared pieces: one Linux account per case, the two published slots in it, real sshd, raw recording."""
import glob, json, os, pwd, re, signal, subprocess, sys, time

HERE = os.path.dirname(os.path.abspath(__file__))
REL = os.environ.get('PROBE_REL', '/rel')
OUT = os.environ.get('PROBE_OUT', '/probe-out')
DRIVER = os.environ['PROBE_DRIVER']
KEY = os.environ['PROBE_KEY']
QUIET = 'export ORCA_TELEMETRY_DISABLED=1 DO_NOT_TRACK=1 ORCA_BACKGROUND_LAUNCH=1; '

def one(pattern):
    found = glob.glob(pattern)
    assert len(found) == 1, (pattern, found)
    return found[0]

SERVER = 'patched' if os.environ.get('PROBE_SERVER') == 'patched' else 'bun'
BUN_SLOT, NODE_SLOT = one(f'{REL}/{SERVER}/*/orcad'), one(f'{REL}/node/*/orcad')
NODE_BIN = one(f'{REL}/node/*/runtimes/node-*/bin/node')
BUN, NODE = (open(f'{d}/.version').read().strip() for d in (BUN_SLOT, NODE_SLOT))

def sh(line, check=True, **kw):
    done = subprocess.run(['bash', '-c', line], capture_output=True, text=True, **kw)
    if check and done.returncode:
        raise RuntimeError(f'{line[:200]} -> {done.returncode}: {done.stderr[-600:]}')
    return done.stdout

def read(path):
    with open(path) as f:
        return f.read()

class Case:
    def __init__(self, name, home_root='/home', env=None, kind=None, expect=None):
        self.name, self.user = name, 'h' + name.replace('-', '').replace('_', '')[:24]
        self.home = f'{home_root}/{self.user}'
        self.data = f'{self.home}/.orca-data'
        self.env, self.kind, self.expect = env or {}, kind, expect
        self.mount, self.dir = None, f'{OUT}/{name}'
        os.makedirs(self.dir, exist_ok=True)
        self.events, self.procs, self.pid = [], [], None

    def note(self, kind, **data):
        self.events.append({'t': time.time(), 'kind': kind, **data})
        with open(f'{self.dir}/events.jsonl', 'a') as f:
            f.write(json.dumps(self.events[-1]) + '\n')
        print(f'[{self.name}] {kind} {json.dumps(data)[:400]}', flush=True)

    def install(self):
        sh(f'useradd -M -d {self.home} -s /bin/bash {self.user} && install -d -m 755 -o {self.user} {self.home}')
        sh(f'install -d -m 700 {self.home}/.ssh {self.home}/.orca-remote && cp {KEY}.pub {self.home}/.ssh/authorized_keys')
        sh(f'cp -r {BUN_SLOT} "{self.home}/.orca-remote/orcad-{BUN}" && cp -r {NODE_SLOT} "{self.home}/.orca-remote/orcad-{NODE}"'
           f' && cp -r {os.path.dirname(NODE_SLOT)}/runtimes {self.home}/.orca-remote/runtimes')
        sh(f'install -d -m 700 {self.data} && chown -R {self.user}: {self.home}')
        self.slot = f'{self.home}/.orca-remote/orcad-{BUN}'
        self.own = pwd.getpwnam(self.user)

    def drive(self, command, *rest, **env):
        os.makedirs('/tmp/probe-desktop', exist_ok=True)
        done = subprocess.run([NODE_BIN, DRIVER, command, self.user, self.home, BUN, NODE, *rest],
            capture_output=True, text=True, env={
                'PATH': os.environ['PATH'], 'HOME': '/tmp/probe-desktop', 'PROBE_KEY': KEY,
                'PROBE_DATA': self.data, 'ORCA_BACKGROUND_LAUNCH': '1', 'DO_NOT_TRACK': '1',
                'ORCA_TELEMETRY_DISABLED': '1', 'PROBE_SSH_PORT': os.environ.get('PROBE_SSH_PORT', '22'), **env})
        results = [json.loads(l[7:]) for l in done.stdout.splitlines() if l.startswith('RESULT ')]
        answer = results[-1] if results else {'answer': 'HARNESS_ERROR', 'error': done.stderr[-800:]}
        answer['ssh2'] = bool(results) and results[0].get('systemSsh') is False
        return answer

    def launch(self, stdout=None):
        self.note('pair', **self.drive('pair'))
        extra = ''.join(f'export {k}={v}; ' for k, v in self.env.items())
        answer = self.drive('launch', *([stdout] if stdout else []), PROBE_LAUNCH_PREFIX=QUIET + extra)
        self.pid = int(answer['launched'].split()[-1]) if answer.get('launched', '').split() else None
        self.note('launch', pid=self.pid, error=answer.get('error'))
        if self.pid is None:
            raise RuntimeError('launch failed')
        self.recorder = subprocess.Popen([sys.executable, f'{HERE}/recorder.py', str(self.pid), '100000', f'{self.dir}/raw.jsonl'])
        self.procs.append(self.recorder)

    def alive(self):
        try:
            return read(f'/proc/{self.pid}/stat').rpartition(') ')[2][0] not in 'ZX'
        except OSError:
            return False

    def published(self):
        try:
            return 'orca_server_ready' in read(f'{self.slot}/.orcad-readiness')
        except OSError:
            return False

    def age(self):
        started = int(read(f'/proc/{self.pid}/stat').rpartition(') ')[2].split()[19])
        return float(read('/proc/uptime').split()[0]) - started / os.sysconf('SC_CLK_TCK')

    def main_thread(self):
        at = {}
        for name in ('wchan', 'syscall', 'stat'):
            try:
                text = read(f'/proc/{self.pid}/task/{self.pid}/{name}')
                at[name] = text.rpartition(') ')[2][0] if name == 'stat' else text.split(' 0x')[0]
            except OSError as error:
                at[name] = f'errno {error.errno}'
        return at

    def family(self):
        rows = [l.split(None, 2) for l in sh('ps -eo pid=,ppid=,args=').splitlines()]
        ids, size = {self.pid}, 0
        while size != len(ids):
            size = len(ids)
            ids |= {int(r[0]) for r in rows if int(r[1]) in ids}
        return [(int(r[0]), r[2]) for r in rows if int(r[0]) in ids]

    def io_state(self):
        """Asked as the server's own user over the same SSH path the check uses. Ended children are listed apart."""
        pids = ' '.join(str(p) for p, _ in self.family())
        answer = self.drive('exec', f'for p in {pids}; do s=$(sed "s/.*) //" /proc/$p/stat 2>/dev/null | cut -c1); '
                            'if grep -q ^wchar: /proc/$p/io 2>/dev/null; then echo "$s:ok"; else echo "$s:no"; fi; done; '
                            f'echo "wchan=$(cat /proc/{self.pid}/wchan)"')
        words = answer.get('out', '').split()
        rows = [w for w in words if ':' in w and not w.startswith(':')]
        return {'io_ok': any(w[0] != 'Z' for w in rows) and all(w.endswith('ok') for w in rows if w[0] != 'Z'),
                'zombies_unreadable': sum(w == 'Z:no' for w in rows), 'seen_by_user': words}

    def daemon(self):
        """Sockets of the server whose other end belongs to its terminal daemon, connected right now."""
        daemons = [p for p, a in self.family() if 'daemon-entry' in a]
        owner, pairs = {}, []
        for line in sh('ss -xpH state connected 2>/dev/null', check=False).splitlines():
            part = line.split()
            pid = re.search(r'pid=(\d+)', line)
            inodes = [x for x in part if x.isdigit()][-2:]
            if pid and len(inodes) == 2:
                owner[inodes[0]] = int(pid[1])
                pairs.append(inodes)
        links = sum(owner[a] == self.pid and owner.get(b) in daemons for a, b in pairs)
        return {'pids': daemons, 'links': links}

    def check(self, label='check', **env):
        before = {**self.io_state(), 'age': round(self.age(), 1), 'published': self.published(),
                  'main': self.main_thread(), 'daemon': self.daemon()}
        answer = self.drive('check', **env)
        end = {'alive': self.alive()}
        if end['alive']:
            end |= {**self.io_state(), 'published': self.published(), 'main': self.main_thread(), 'daemon': self.daemon()}
        self.note(label, before=before, answer=answer, end=end)
        return answer

    def log_tail(self, lines=12):
        text = sh(f'tail -n {lines} {self.slot}/orcad.log 2>/dev/null | cut -c1-240', check=False)
        return text.replace(self.home, '~').splitlines()

    def stop(self):
        self.note('log', tail=self.log_tail())
        for p in self.procs:
            p.terminate()
        for pid, _ in (self.family() if self.pid and self.alive() else []):
            try:
                os.kill(pid, signal.SIGKILL)
            except OSError:
                pass
        sh(f'pkill -KILL -u {self.user}', check=False)
        if self.mount:
            time.sleep(1)
            sh(f'umount {self.mount} || umount -l {self.mount}', check=False)

def full_pipe(path, owner):
    """A pipe with no room left and a reader that never reads: whoever writes to it waits for good."""
    os.mkfifo(path)
    os.chown(path, owner.pw_uid, owner.pw_gid)
    fd = os.open(path, os.O_RDWR | os.O_NONBLOCK)
    for size in (4096, 1):
        try:
            while True:
                os.write(fd, b'\n' * size)
        except BlockingIOError:
            pass
    return fd

def silent_fifo(case, name):
    """A file that never opens: reading it waits for a writer that never comes."""
    path = f'{case.data}/{name}'
    sh(f'install -d -m 700 -o {case.user} {os.path.dirname(path)}' if os.path.dirname(name) else 'true')
    sh(f'd={case.data}; p={os.path.dirname(name)}; while [ -n "$p" ] && [ "$p" != . ]; do chown {case.user}: "$d/$p"; p=$(dirname "$p"); done')
    pipe = f'/run/fifo-{case.user}'
    os.mkfifo(pipe, 0o600)
    os.chown(pipe, case.own.pw_uid, case.own.pw_gid)
    os.symlink(pipe, path)
    os.chown(path, case.own.pw_uid, case.own.pw_gid, follow_symlinks=False)

def block_main_thread(case):
    """Puts the main thread into pause(2) with a debugger and lets go; the other threads run on."""
    out = sh(f"gdb -p {case.pid} -batch -nx -iex 'set auto-load no' -ex 'set confirm off' "
             f"-ex 'thread find {case.pid}' -ex 'info symbol $pc' -ex 'p (long)&pause' -ex 'set $pc=(long)&pause' -ex detach 2>&1 | tail -n 12", check=False)
    case.note('gdb', out=out[-900:])
