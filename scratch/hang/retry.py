"""The desktop's own retry against a server that hangs in its start: python3 retry.py <row+row+...> <rounds> <first round>.
Row names are listed in ROWS. Prints no verdicts; judge_retry.py reads the raw files."""
import itertools, struct, threading, traceback
from lab import *

DESKTOP = os.path.join(os.path.dirname(DRIVER), 'desktop.cjs')
SPIN = os.environ.get('PROBE_SPIN_LIB', '/opt/probe/spin.so')
FILES = {'main-early': 'orca-profile-index.json', 'loop-mid': 'profiles/local-default/orca-worktree-removals.json'}
# The check looks every 5 s from its first line on. The thread runs across the second look and ends well before 1 s of CPU.
SPIN_AT, SPIN_MS = 4.85, 750
WATCH_STOPPED, WATCH_LOST, SLOW_FOR = 630, 480, 430
NEXT = itertools.count(1)

def wait(until, limit, step=0.25):
    end = time.time() + limit
    while time.time() < end:
        if until():
            return True
        time.sleep(step)
    return bool(until())

def started(pid):
    """Start time in ticks of a process that still lives, else None."""
    try:
        now = read(f'/proc/{pid}/stat').rpartition(') ')[2].split()
        return None if now[0] in 'ZX' else int(now[19])
    except OSError:
        return None

def alive_since(pid, at):
    """Whether that process is the one started at `at`, not a later one with its number."""
    ticks = started(pid)
    return ticks is not None and abs(float(read('/proc/uptime').split()[0]) - ticks / os.sysconf('SC_CLK_TCK') - (time.time() - at)) < 3

class Desktop:
    def __init__(self, case, name, number, pairing, ssh_port=None, pause=None, extra={}, script=('desktop.cjs',)):
        self.case, self.name, self.events = case, name, []
        env = {'PATH': os.environ['PATH'], 'HOME': f'/tmp/desk-{case.user}-{name}', 'PROBE_KEY': KEY, 'ORCA_BACKGROUND_LAUNCH': '1', 'DO_NOT_TRACK': '1',
               'ORCA_TELEMETRY_DISABLED': '1', 'PROBE_SSH_PORT': str(ssh_port or os.environ.get('PROBE_SSH_PORT', '22')), 'PROBE_ENV': f'11111111-2222-4333-8444-{number:012d}'}
        if pause: env['PROBE_PAUSE'] = pause
        env |= extra
        os.makedirs(env['HOME'], exist_ok=True)
        self.process = subprocess.Popen([NODE_BIN, os.path.join(os.path.dirname(DRIVER), script[0]), *script[1:], case.user, pairing, str(case.port), str(24000 + number), env['HOME'] + '/data'],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=open(f'{case.dir}/desktop-{name}.err', 'w'), text=True, env=env)
        threading.Thread(target=self.follow, daemon=True).start()

    def follow(self):
        with open(f'{self.case.dir}/desktop-{self.name}.jsonl', 'w', buffering=1) as f:
            for line in self.process.stdout:
                f.write(line)
                try: self.events.append(json.loads(line))
                except ValueError: pass

    def tell(self, word):
        self.process.stdin.write(word + '\n'); self.process.stdin.flush()

    def last(self, kind):
        return next((e for e in reversed(self.events) if e['kind'] == kind), None)

    def up(self):
        s = self.last('status')
        return bool(s and s['verification'] == 'verified' and s['transport'] == 'ready')

    def ask(self):
        at = time.time()
        self.tell('request')
        wait(lambda: (self.last('answer') or {}).get('began', 0) >= at - 0.01, 40)
        return self.last('answer')

class Retry(Case):
    def __init__(self, row, round_, desktops=1):
        super().__init__(f'{row}-{round_}', kind=row)
        self.number = next(NEXT)
        self.port, self.data, self.desktops = 21000 + self.number, f'{self.home}/.orca', []
        self.launches, self.over = f'{self.home}/fake/launches.log', threading.Event()
        self.seen, self.extra, self.spun = [], [], []

    app = {}
    def prepare(self):
        self.install()
        sh(f'install -d -o {self.user} {self.home}/fake')
        self.word = f'/run/spin-{self.user}'
        with open(self.word, 'wb') as f:
            f.write(b'\0' * 4096)
        os.chown(self.word, self.own.pw_uid, self.own.pw_gid)
        # Writes down every server start of every desktop: the PID stays the same through each exec.
        with open(f'{self.home}/fake/nohup', 'w') as f:
            f.write(f'''#!/bin/sh
case "$1" in *{BUN}*) what=bun;; *) what=node;; esac
echo "$what $$ $(date +%s.%N)" >> ~/fake/launches.log
[ $what = node ] && [ -e ~/fake/broken ] && exit 1
[ $what = node ] || [ ! -e ~/fake/second ] && exec /usr/bin/nohup "$@"
set -- env LD_PRELOAD={SPIN} PROBE_SPIN={self.word} "$@"
[ -e ~/fake/block ] && exec /usr/bin/nohup "$@" > /run/probe-{self.user}
exec /usr/bin/nohup "$@"
''')
        with open(f'{self.home}/.bashrc', 'w') as f:
            f.write(f'{QUIET}export PATH={self.home}/fake:$PATH\n')
        sh(f'chmod 755 {self.home}/fake/nohup; chown {self.user}: {self.home}/.bashrc')
        self.note('pair', **self.drive('pair', **self.app))

    def drive(self, *args, **env):
        return super().drive(*args, PROBE_SERVER_PORT=str(self.port), **env)

    def servers(self):
        """Every server any desktop started, with the living ones marked."""
        try: rows = [l.split() for l in read(self.launches).splitlines()]
        except OSError: rows = []
        return [(what, int(pid), float(at), alive_since(int(pid), float(at))) for what, pid, at in rows]

    def daemons(self):
        return [int(l.split()[0]) for l in sh(f'ps -u {self.user} -o pid=,args=').splitlines() if 'daemon-entry' in l]

    def first_server(self, terminals=True):
        wake = self.drive('wake', '1')['wakes'][0]
        self.note('first', outcome=wake['outcome'], error=wake.get('error'))
        self.first = self.pid = int(read(f'{self.slot}/.orcad-pid'))
        self.pairing = f'/tmp/pairing-{self.user}'
        with open(self.pairing, 'w') as f:
            f.write(next(json.loads(l)['pairing']['url'] for l in read(f'{self.slot}/.orcad-readiness').splitlines() if 'orca_server_ready' in l))
        self.note('signed-in-first', **self.drive('signin', self.pairing))
        self.opened = None
        if terminals:
            sh('cp %s/terminals.py /tmp/terminals-%s.py; chmod 755 /tmp/terminals-%s.py' % (HERE, self.user, self.user))
            self.opened = self.terminals('open')
            self.programs = self.processes()
            self.note('terminal', **self.opened)

    def terminals(self, what):
        out = sh(f'runuser -u {self.user} -- env HOME={self.home} python3 /tmp/terminals-{self.user}.py {self.data} {what} 2>&1', check=False)
        return json.loads(out.split('TERMINALS ', 1)[1]) if 'TERMINALS ' in out else {'error': out[-900:]}

    def processes(self):
        found = {}
        for line in sh(f'ps -u {self.user} -o pid=,args=').splitlines():
            pid, args = line.strip().split(None, 1)
            name = next((n for n in ('count.py fast', 'count.py slow', 'screen.py') if n in args), None) or next((f'shell {k}' for k, v in self.opened['shells'].items() if str(v) == pid), None)
            if name:
                found[name] = [int(pid), int(read(f'/proc/{pid}/stat').rpartition(') ')[2].split()[19])]
        return found

    def desktop(self, name='a'):
        d = Desktop(self, name, next(NEXT) + 500, self.pairing)
        self.desktops.append(d)
        return d

    def connected(self, d, limit=60):
        if not wait(lambda: d.up() and any(e['kind'] == 'stream' and e['type'] == 'response' for e in d.events), limit):
            raise RuntimeError(f'desktop {d.name} never connected: {d.events[-3:]}')
        self.note('connected', desktop=d.name)
        time.sleep(3)

    def stop_first(self):
        os.kill(self.first, signal.SIGTERM)
        if not wait(lambda: started(self.first) is None, 40):
            raise RuntimeError('the first server did not stop')
        open(f'{self.home}/fake/second', 'w').close()
        self.note('stopped', daemons=self.daemons())

    def connect(self, d, word='connect'):
        """The user clicks Connect until a server starts: a click can join a redial under way, which starts none."""
        wait(lambda: not d.up(), 20)
        for _ in range(6):
            number = len(self.servers())
            self.note('connect', desktop=d.name)
            d.tell(word)
            if wait(lambda: len(self.servers()) > number, 8, 0.005):
                return
        raise RuntimeError('Connect started no server')

    def second_server(self, limit=60):
        if not wait(lambda: len(self.servers()) > 1, limit, 0.05):
            raise RuntimeError('no second server was started')
        what, self.pid, self.began, _ = self.servers()[1]
        self.ticks = started(self.pid)
        # The log line is written before the last exec; the recorder names the processes by their command.
        time.sleep(1)
        self.recorder = subprocess.Popen([sys.executable, f'{HERE}/recorder.py', str(self.pid), '100000', f'{self.dir}/raw.jsonl'])
        self.procs.append(self.recorder)
        self.note('second', what=what, pid=self.pid, began=self.began)

    def install_hang(self, how):
        if how in ('publish-main', 'gaveup'):
            full_pipe(f'/run/probe-{self.user}', self.own)
            open(f'{self.home}/fake/block', 'w').close()
            return
        path = f'{self.data}/{FILES[how]}'
        if os.path.exists(path):
            os.rename(path, path + '.kept')
        silent_fifo(self, FILES[how])

    def watch(self, how, misses):
        """Until `over`: who runs; gives the blocked file back once the hung server is gone; makes the wanted looks miss."""
        late = f'{self.data}/{FILES[how]}' if how in FILES else None
        last, looked, blocked = None, 0, False
        while not self.over.is_set():
            bun = started(self.pid) == self.ticks
            if not bun and late and os.path.islink(late):
                os.unlink(late)
                if os.path.exists(late + '.kept'):
                    os.rename(late + '.kept', late)
            if time.time() - looked > 0.5:
                looked = time.time()
                alive = [(w, p) for w, p, _, up in self.servers() if up]
                try: lock = json.loads(read(f'{self.data}/orcad.lock')).get('pid')
                except (OSError, ValueError): lock = None
                now = (alive[-1][1] if alive else None, bool(alive), lock, self.daemons(), alive)
                if now != last:
                    self.seen.append([round(time.time(), 2), *now]); last = now
                if how == 'publish-main' and not blocked and bun and time.time() - self.began > 25:
                    blocked = True
                    block_main_thread(self)
            time.sleep(0.05)

    def spoil(self, misses):
        """Lets one thread of the real server really run at one look of the check, `misses` checks in a row."""
        done = set()
        hertz = os.sysconf('SC_CLK_TCK')
        while not self.over.is_set() and len(self.spun) < misses:
            now = float(read('/proc/uptime').split()[0])
            for name in os.listdir('/proc'):
                if not name.isdigit() or name in done:
                    continue
                try:
                    if os.stat(f'/proc/{name}').st_uid != self.own.pw_uid or '/node\0' not in (line := read(f'/proc/{name}/cmdline')) or 'HUNG ' not in line or line.startswith(('sh\0', '/bin/sh\0')):
                        continue
                except OSError:
                    continue
                begun = started(name)
                if begun is None or now - begun / hertz < SPIN_AT:
                    continue
                done.add(name)
                with open(self.word, 'r+b') as f:
                    turn = len(self.spun) + 1
                    f.seek(4); f.write(SPIN_MS.to_bytes(4, 'little')); f.seek(0); f.write(turn.to_bytes(4, 'little')); f.flush()
                # The thread sleeps in a shared futex; a signal-free wake needs the same call.
                wake(self.word)
                at = time.time()
                time.sleep(SPIN_MS / 1000 + 0.15)
                raw = read_bytes(self.word)
                turn, ms, pid, tid, spun, ended = struct.unpack('IIiidd', raw[:32])
                self.spun.append({'check_pid': int(name), 'at': at, 'pid': pid, 'tid': tid, 'began': spun, 'ended': ended, 'ms': ms})
                self.note('spun', **self.spun[-1])
                break
            time.sleep(0.05)

    def node(self):
        """The Node server that published, if it is there."""
        try:
            at = f'{self.home}/.orca-remote/orcad-{NODE}'
            pid = int(read(f'{at}/.orcad-pid'))
            ready = next(json.loads(l) for l in read(f'{at}/.orcad-readiness').splitlines() if 'orca_server_ready' in l)
            return ready if ready['health']['pid'] == pid and started(pid) else None
        except (OSError, StopIteration, ValueError, KeyError):
            return None

    def stop(self):
        self.over.set()
        for t in self.extra:
            t.join()
        for d in self.desktops:
            try: d.tell('quit')
            except OSError: pass
        time.sleep(1)
        for d in self.desktops:
            d.process.kill()
        self.note('servers', all=self.servers(), seen=self.seen)
        sh(f'iptables -S OUTPUT | grep -- "--uid-owner {self.own.pw_uid} " | sed "s/^-A/iptables -D/" | sh', check=False)
        super().stop()

def read_bytes(path):
    with open(path, 'rb') as f:
        return f.read()

def wake(path):
    import ctypes, mmap, platform
    libc = ctypes.CDLL(None, use_errno=True)
    with open(path, 'r+b') as f:
        m = mmap.mmap(f.fileno(), 4096)
        word = ctypes.c_uint32.from_buffer(m)
        libc.syscall(ctypes.c_long({'x86_64': 202, 'aarch64': 98}[platform.machine()]), ctypes.byref(word), 1, 1 << 30, None, None, 0)
        del word
        m.close()

def guarded(case, body):
    try:
        body()
    except Exception as error:
        case.note('fault', error=repr(error)[:500], where=traceback.format_exc()[-700:])
    finally:
        try: case.stop()
        except Exception as error: case.note('fault', error='stop: ' + repr(error)[:300])

def helper(case, job):
    def run():
        try: job()
        except Exception as error: case.note('fault', error='helper: ' + repr(error)[:300], where=traceback.format_exc()[-500:])
    t = threading.Thread(target=run); t.start(); case.extra.append(t)

def tried(d):
    """Times of the new path's tries: it reads the record without the steps a redial does before it."""
    told = [e for e in list(d.events) if e['kind'] == 'exec']
    return [e['t'] for before, e in zip([{}] + told, told)
            if "orcad-active.json'" in (e.get('head') or '') and not ('ldd' in (before.get('head') or '') and e['t'] - before['t'] < 1)]

def slow_pace(case, d, after):
    """Waits until the host has been stopped for ten minutes, then for the next try at the slow pace, then `after` more seconds."""
    at, number = time.time(), len(case.servers())
    time.sleep(660)
    seen = len(tried(d))
    if not wait(lambda: len(tried(d)) > seen, 330):
        raise RuntimeError('no try at the slow pace')
    time.sleep(after)
    case.note('idle', began=at, watched=round(time.time() - at, 1), started_since=len(case.servers()) - number, last_try=tried(d)[-1])

def moved_record(case):
    """Another desktop puts another version into the record of a stopped host and starts nothing."""
    def body():
        case.prepare()
        case.first_server(terminals=False)
        d = case.desktop()
        case.connected(d)
        case.stop_first()
        slow_pace(case, d, 5)
        at, number = time.time(), len(case.servers())
        case.note('activate', **case.drive('activate', NODE))
        time.sleep(540)
        case.note('record-moved', at=at, tried=tried(d), started_since=len(case.servers()) - number, alive=[s[:2] for s in case.servers() if s[3]])
    guarded(case, body)

class At:
    """A `sleep` of that user under exactly this process number; `pid` is None if it stayed taken for 120 s."""
    def __init__(self, pid, own):
        self.helper = subprocess.Popen([sys.executable, '-I', f'{os.path.dirname(os.path.abspath(__file__))}/spawn_at.py', *map(str, (pid, own.pw_uid, own.pw_gid, 120))], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
        said = self.helper.stdout.readline().split(' ', 3)
        self.pid = int(said[0]) or None if len(said) == 4 else None
        self.at, self.taken, self.by = (float(said[1]), int(said[2]), said[3].strip()) if len(said) == 4 else (None, None, None)
        self.error = None if self.pid else self.helper.communicate()[1][-300:]
    def poll(self): return self.helper.poll()
    def kill(self):
        if self.poll() is None: os.kill(self.pid, signal.SIGKILL)
    def wait(self): return self.helper.wait()

def reuse(case, gap=3.0):
    """Gives the number of a server that has ended to an unrelated process of the same user, `gap` seconds or more after the last refresh of its lock."""
    lock, path = f'{case.data}/orcad.lock', f'/proc/{case.pid}'
    while not case.over.is_set() and os.path.exists(path):
        time.sleep(0.01)
    refreshed = os.stat(lock).st_mtime
    time.sleep(max(0, refreshed + gap - time.time()))
    other = At(case.pid, case.own)
    if other.pid:
        case.other = (other, started(other.pid))
        return case.note('reused', pid=other.pid, taken=other.taken, by=other.by, at=other.at, start_ticks=case.other[1], start_by_ticks=round(time.time() - float(read('/proc/uptime').split()[0]) + case.other[1] / os.sysconf('SC_CLK_TCK'), 2), refreshed=refreshed, gap=round(other.at - refreshed, 2), lock_same=os.stat(lock).st_mtime == refreshed)
    case.note('reused', pid=None, taken=other.taken, by=other.by, error=other.error)

def hung(case, when, how, misses, names=('a',), idle=0, reused=False, late=None):
    """`before`: the desktops had been connected, and one click on Connect started the server that then hung.
    `new`: nobody had been connected; the desktop comes up against the server that hangs. Nobody asks after that."""
    # The slow pace: up to 300 s to the next try in place of the minimum age and 60 s.
    # A reused number counts as free only once the dead server's lock is 5 minutes old.
    limit = (485 if reused else 240 if how == 'gaveup' else 540 if late is not None else 480) + 75 * misses + (60 if len(names) > 1 else 0)
    def body():
        case.prepare()
        case.first_server()
        before = case.daemons()
        if when == 'before':
            for name in names:
                case.connected(case.desktop(name))
        case.stop_first()
        if idle:
            at, number = time.time(), len(case.servers())
            time.sleep(idle)
            case.note('idle', began=at, watched=round(time.time() - at, 1), started_since=len(case.servers()) - number)
        if late is not None:
            slow_pace(case, case.desktops[0], late)
        case.install_hang(how)
        if late is not None:
            # Another desktop starts the server and is closed at once, so only the first one can act.
            other = Desktop(case, 'starter', next(NEXT) + 500, case.pairing)
            case.procs.append(other.process)
            if not wait(lambda: len(case.servers()) > 1, 60, 0.005):
                raise RuntimeError('the other desktop started no server')
            time.sleep(0.5)
            other.process.kill()
        elif when == 'before':
            case.connect(case.desktops[0], 'click' if idle else 'connect')
        else:
            for name in names:
                case.desktop(name)
        case.second_server()
        helper(case, lambda: case.watch(how, misses))
        if reused:
            case.other = None
            helper(case, lambda: reuse(case))
        if misses:
            helper(case, lambda: case.spoil(misses))
        up_at = {}
        def all_up():
            if case.node():
                up_at.setdefault('node', time.time())
                for d in case.desktops:
                    if d.up():
                        up_at.setdefault(d.name, next(e['t'] for e in reversed(d.events) if e['kind'] == 'status'))
            return len(up_at) == len(names) + 1
        # The last 1000 lines of the fast printer must still reach back before a handover.
        wait(lambda: all_up() or ('node' in up_at and time.time() - up_at['node'] > 8), limit + 60)
        soon = case.terminals('look') if 'node' in up_at else {'error': 'no Node server'}
        ok = wait(all_up, max(1, case.began + limit + 60 - time.time()))
        case.note('recovered', all=ok, limit=limit, began=case.began, at=up_at)
        time.sleep(60)
        later, after = case.terminals('look'), case.processes()
        answers = {d.name: d.ask() for d in case.desktops}
        typed, node = case.terminals('type'), case.node()
        case.note('answers', answers=answers, up={d.name: d.up() for d in case.desktops})
        if reused and case.other:
            case.note('reused-after', alive=case.other[0].poll() is None and started(case.other[0].pid) == case.other[1])
        case.note('terminals', soon=soon, later=later, typed=typed)
        case.note('printed', **{n: read(f'{case.home}/{n}.log').splitlines() for n in ('fast', 'slow', 'screen')})
        node_log = f'{case.home}/.orca-remote/orcad-{NODE}/orcad.log'
        case.note('moved', how=how, when=when, misses=misses, limit=limit, seen=case.seen, daemons_before=before, daemons_after=case.daemons(), programs_before=case.programs, programs_after=after,
                  health=(node or {}).get('health'), goal_log=[l[:300] for l in (read(node_log) if os.path.exists(node_log) else '').splitlines() if '[daemon]' in l][-10:])
    guarded(case, body)

FENCE = '.orca-remote/.orcad-activation-transaction'
def follow_fence(case):
    """Writes down every change of the start lock: whose it is, whether its holder lives, the journal beside it, the record and the server."""
    last, root = None, f'{case.home}/{FENCE}'
    def content(path):
        try: return read(path)
        except OSError: return None
    while not case.over.is_set():
        holder = content(f'{root}/.install-lock/.holder-pid')
        journals = [content(f) for f in sorted(glob.glob(f'{root}/*.json'))]
        now = (content(f'{root}/.install-lock/.orca-fence-owner'), bool(holder and holder.isdigit() and started(int(holder))), content(f'{root}/.install-lock/.holder-flock'),
               journals, (json.loads(content(f'{case.home}/.orca-remote/orcad-active.json') or '{}')).get('active'), started(case.pid) == case.ticks)
        if now != last:
            case.fence.append([time.time(), *now]); last = now
        time.sleep(0.1)

def slow_line(port, delay):
    """A way to the ssh server on which every byte arrives `delay` seconds late, in both directions."""
    import queue, socket
    door = socket.create_server(('127.0.0.1', 0))
    def carry(a, b):
        line = queue.Queue()
        def send():
            while True:
                at, data = line.get()
                time.sleep(max(0, at - time.time()))
                try: b.sendall(data) if data else b.shutdown(socket.SHUT_WR)
                except OSError: return
                if not data: return
        threading.Thread(target=send, daemon=True).start()
        while True:
            try: data = a.recv(65536)
            except OSError: data = b''
            line.put((time.time() + delay, data))
            if not data: return
    def serve():
        while True:
            a = door.accept()[0]; b = socket.create_connection(('127.0.0.1', port))
            for pair in ((a, b), (b, a)):
                threading.Thread(target=carry, args=pair, daemon=True).start()
    threading.Thread(target=serve, daemon=True).start()
    return door.getsockname()[1]

def follow_sshd(case, port):
    """Writes down, with the time, what that ssh server logs about this case's account from now on."""
    path = f'{OUT}/sshd-{port}.log'
    at = os.path.getsize(path)
    def run():
        nonlocal at
        rest = ''
        while not case.over.is_set():
            with open(path, errors='replace') as f:
                f.seek(at); text = f.read(); at = f.tell()
            *lines, rest = (rest + text).split('\n')
            for line in lines:
                if re.search(rf'\b{case.user}\b', line):
                    case.sshd.append([time.time(), port, line[:200]])
            time.sleep(0.2)
    case.sshd = []
    helper(case, run)

def server(case):
    """The server that published, of either kind."""
    if case.node(): return case.node()
    try:
        pid = int(read(f'{case.slot}/.orcad-pid'))
        ready = next(json.loads(l) for l in read(f'{case.slot}/.orcad-readiness').splitlines() if 'orca_server_ready' in l)
        return ready if ready['health']['pid'] == pid and started(pid) else None
    except (OSError, StopIteration, ValueError, KeyError):
        return None

def on_host(case):
    """Everything a start, a stop or a move writes on the host: content, and the time except for the lock the server refreshes."""
    import hashlib
    root, out = f'{case.home}/.orca-remote', {}
    for path in sorted(glob.glob(f'{root}/*.json') + glob.glob(f'{root}/orcad-*/.orcad-*') + glob.glob(f'{root}/.orcad-activation-transaction/**', recursive=True, include_hidden=True) + [f'{case.data}/orcad.lock']):
        try:
            if os.path.isfile(path): out[path.replace(case.home, '~')] = [hashlib.sha256(read_bytes(path)).hexdigest()[:16], None if path.endswith('orcad.lock') else os.stat(path).st_mtime]
        except OSError: pass
    return out

def asleep(case, point, cause):
    """A desktop stops dead in the middle of a start and loses its lock to another one; then it goes on. `drop`: the host closes the silent connection.
    `holder`: only the lock's holder ends, so the connection still works and the lock's own check has to stop it."""
    def body():
        case.prepare()
        case.first_server()
        before = case.daemons()
        d = case.desktop()
        case.connected(d)
        case.stop_first()
        port = 2223 if cause == 'holder' else 2222 if point == 'wait' else 2224
        follow_sshd(case, port)
        if point == 'wait': case.install_hang('loop-mid')
        number = len(case.servers())
        other = Desktop(case, 'starter', next(NEXT) + 500, case.pairing, port, point)
        case.procs.append(other.process)
        if not wait(lambda: other.last('paused-at'), 240, 0.02):
            raise RuntimeError('the other desktop never came to that point')
        root = f'{case.home}/{FENCE}/.install-lock'
        token, holder = read(f'{root}/.orca-fence-owner').strip(), int(read(f'{root}/.holder-pid'))
        case.note('asleep', point=point, cause=cause, state=read(f'/proc/{other.process.pid}/stat').rpartition(') ')[2][0], token=token, holder=holder, holder_alive=bool(started(holder)),
                  marked=read(f'{root}/.holder-flock'), started_since=len(case.servers()) - number)
        case.fence = []
        if point == 'wait':
            case.second_server()
            helper(case, lambda: case.watch('loop-mid', 0))
        else:
            case.ticks = -1
            helper(case, lambda: case.watch('none', 0))
        helper(case, lambda: follow_fence(case))
        if cause == 'holder':
            time.sleep(2)
            os.kill(holder, signal.SIGKILL)
        if not wait(lambda: not started(holder), 900):
            raise RuntimeError('the holder never ended')
        case.note('holder-gone', at=time.time())
        if point != 'wait':
            time.sleep(1)
            case.connect(d)
        back = wait(lambda: server(case) and d.up(), 700)
        soon = case.terminals('look') if server(case) else {'error': 'no server'}
        time.sleep(5)
        was, servers, at = on_host(case), case.servers(), time.time()
        case.note('waking', at=at, back=back, servers=servers, sshd=list(case.sshd))
        other.process.send_signal(signal.SIGCONT)
        time.sleep(120)
        now = on_host(case)
        case.note('woken', at=at, servers=case.servers(), changed=sorted(k for k in {*was, *now} if was.get(k) != now.get(k)), files=len(was), fence=list(case.fence), sshd=list(case.sshd), state=read(f'/proc/{other.process.pid}/stat').rpartition(') ')[2][0])
        later, after = case.terminals('look'), case.processes()
        answer, typed, up = d.ask(), case.terminals('type'), server(case)
        case.note('back', ok=back, answer=answer)
        case.note('terminals', soon=soon, later=later, typed=typed)
        case.note('printed', **{n: read(f'{case.home}/{n}.log').splitlines() for n in ('fast', 'slow', 'screen')})
        log = f'{case.home}/.orca-remote/orcad-{NODE}/orcad.log'
        case.note('moved', seen=case.seen, daemons_before=before, daemons_after=case.daemons(), programs_before=case.programs, programs_after=after, health=(up or {}).get('health'),
                  goal_log=[l[:300] for l in (read(log) if os.path.exists(log) else '').splitlines() if '[daemon]' in l][-10:])
    guarded(case, body)

CARRIES = {'PROBE_APP_VERSION': os.environ.get('PROBE_V1', ''), 'ORCA_ORCAD_TEMPLATE_PATH': '/rel/template1', 'ORCA_BUN_LINUX_SERVER_URL': 'http://127.0.0.1:8099/bun1.tar.zst', 'ORCA_BUN_LINUX_SERVER_ARM64_URL': 'http://127.0.0.1:8099/bun1.tar.zst'}
def files(slot):
    """Every installed file of a server: number on the disk, size and change time. What a running server writes is left out."""
    out = {}
    for base, _, names in os.walk(slot):
        for name in names:
            path = os.path.join(base, name)
            inside = os.path.relpath(path, slot)
            if inside.startswith(('.orcad-', 'orcad.log', '.install-lock')): continue
            try: s = os.lstat(path)
            except OSError: continue
            out[inside] = [s.st_ino, s.st_size, s.st_mtime_ns]
    return out

def active_server(case):
    """The server that the record names, if it published and runs."""
    try:
        slot = f"{case.home}/.orca-remote/orcad-{json.loads(read(f'{case.home}/.orca-remote/orcad-active.json'))['active']}"
        pid = int(read(f'{slot}/.orcad-pid'))
        ready = next(json.loads(l) for l in read(f'{slot}/.orcad-readiness').splitlines() if 'orca_server_ready' in l)
        return ready if ready['health']['pid'] == pid and started(pid) else None
    except (OSError, StopIteration, ValueError, KeyError, TypeError):
        return None

def looked(case, name):
    """One look at the terminals, with the daemon and the programs they belong to, read before and after it."""
    def who(): return {'daemons': [[p, started(p)] for p in case.daemons()], 'programs': case.processes()}
    # The old daemon may take a moment to end after it handed the terminals over.
    wait(lambda: len(case.daemons()) == 1, 8)
    was = who()
    shot = case.terminals('look')
    case.note(name, look=shot, before=was, after=who())
    return shot

def lose_lock(case, other, limit, drop=False, quits=False, look=False):
    """Waits until `other` has stopped itself and its start lock has no holder left."""
    if not wait(lambda: other.last('paused-at') or other.last('one-start') or other.last('outcome'), limit, 0.02) or not other.last('paused-at'):
        raise RuntimeError(f"the other desktop never came to that point: {other.last('one-start') or other.last('outcome')}")
    root = f'{case.home}/{FENCE}/.install-lock'
    token, holder = read(f'{root}/.orca-fence-owner').strip(), int(read(f'{root}/.holder-pid'))
    case.note('asleep', cause='drop' if drop else 'holder', token=token, holder=holder, holder_alive=bool(started(holder)), marked=read(f'{root}/.holder-flock'),
              state=read(f'/proc/{other.process.pid}/stat').rpartition(') ')[2][0], running=[s for s in case.servers() if s[3]])
    if look: looked(case, 'between')
    case.fence = []
    helper(case, lambda: follow_fence(case))
    if quits:
        other.process.kill()
    elif not drop:
        time.sleep(2)
        os.kill(holder, signal.SIGKILL)
    if not wait(lambda: not started(holder), 900):
        raise RuntimeError('the holder never ended')
    case.note('holder-gone', at=time.time())
    time.sleep(1)

def bring_up(case, d, limit=300):
    """The user of the other desktop clicks Connect until the host is back."""
    end = time.time() + limit
    while time.time() < end and not (active_server(case) and d.up()):
        case.note('connect', desktop=d.name)
        d.tell('connect')
        wait(lambda: active_server(case) and d.up(), 45)
    return bool(active_server(case) and d.up())

def last_look(case, d, before, back, soon):
    later, after = case.terminals('look'), case.processes()
    answer, typed, up = d.ask(), case.terminals('type'), active_server(case)
    case.note('back', ok=back, answer=answer)
    case.note('terminals', soon=soon, later=later, typed=typed)
    case.note('printed', **{n: read(f'{case.home}/{n}.log').splitlines() for n in ('fast', 'slow', 'screen')})
    log = f"{case.home}/.orca-remote/orcad-{json.loads(read(f'{case.home}/.orca-remote/orcad-active.json'))['active']}/orcad.log"
    case.note('moved', seen=case.seen, daemons_before=before, daemons_after=case.daemons(), programs_before=case.programs, programs_after=after, health=(up or {}).get('health'),
              goal_log=[l[:300] for l in (read(log) if os.path.exists(log) else '').splitlines() if '[daemon]' in l][-10:])

def reinstalled(case, kind, point):
    """A stopped server lost its program. One desktop starts to install it again, falls asleep and loses the start lock; another one brings the host up; the first goes on.
    `repair`: asleep right after it saw the server stopped; the other desktop installs the files itself. `promote`: asleep with everything uploaded; somebody put the program back meanwhile."""
    def body():
        case.prepare()
        program = 'orcad' if kind == 'bun' else 'orcad.js'
        if kind == 'node':
            case.note('activate', **case.drive('activate', NODE))
            case.slot = f'{case.home}/.orca-remote/orcad-{NODE}'
        case.first_server()
        before = case.daemons()
        d = Desktop(case, 'a', next(NEXT) + 500, case.pairing, extra=CARRIES)
        case.desktops.append(d)
        case.connected(d, 240)
        os.kill(case.first, signal.SIGTERM)
        if not wait(lambda: started(case.first) is None, 40):
            raise RuntimeError('the first server did not stop')
        # The last thing an install leaves; without it the next install empties the folder first.
        sh(f'install -o {case.user} -m 644 /dev/null {case.slot}/.install-complete')
        path = f'{case.slot}/{program}'
        os.rename(path, f'{case.home}/kept')
        case.note('damaged', program=program, slot=os.listdir(case.slot))
        case.ticks = -1
        helper(case, lambda: case.watch('none', 0))
        number = next(NEXT) + 500
        other = Desktop(case, 'starter', number, case.pairing, 2223, point, {**CARRIES, 'PROBE_ONE_START': '1', 'PROBE_DATA': case.data})
        case.procs.append(other.process)
        lose_lock(case, other, 300)
        if point == 'promote': os.rename(f'{case.home}/kept', path)
        back = bring_up(case, d)
        soon = case.terminals('look') if active_server(case) else {'error': 'no server'}
        time.sleep(5)
        was, old, servers, at = files(case.slot), on_host(case), case.servers(), time.time()
        pid = (active_server(case) or {}).get('health', {}).get('pid')
        runs = [os.stat(f'/proc/{pid}/exe').st_ino if pid else None, os.readlink(f'/proc/{pid}/exe').replace(case.home, '~') if pid else None]
        case.note('waking', at=at, back=back, servers=servers, slot=case.slot.replace(case.home, '~'), files=len(was), exe=runs)
        other.process.send_signal(signal.SIGCONT)
        wait(lambda: other.last('one-start'), 240)
        time.sleep(30)
        now, new = files(case.slot), on_host(case)
        case.note('woken', at=at, servers=case.servers(), answer=other.last('one-start'), changed=sorted(k for k in {*was, *now} if was.get(k) != now.get(k) and not k.startswith('.stage-'))[:400], stages_left=sorted({k.split('/')[0] for k in now if k.startswith('.stage-')}), state_changed=sorted(k for k in {*old, *new} if old.get(k) != new.get(k)),
                  exe=os.readlink(f'/proc/{pid}/exe').replace(case.home, '~') if pid and started(pid) else None, install_lock=os.path.exists(f'{case.slot}/.install-lock'), fence=list(case.fence))
        last_look(case, d, before, back, soon)
    guarded(case, body)

def update_state(case):
    """What the host says about its version: the record, an unfinished update, the lock, and whether the server that runs is the recorded one."""
    root, record = f'{case.home}/.orca-remote', json.loads(read(f'{case.home}/.orca-remote/orcad-active.json'))
    return {'active': record.get('active'), 'app': record.get('activeAppVersion'), 'journal': os.path.exists(f'{root}/.orcad-activation-transaction/transaction.json'), 'lock': os.path.exists(f'{root}/.orcad-activation-transaction/.install-lock'),
            'recorded_runs': ((active_server(case) or {}).get('health') or {}).get('pid'), 'running': [s[:2] for s in case.servers() if s[3]]}

def updating(case, cause, how='stop'):
    """An update to the next version stops when the new server runs and only the record is left to write.
    `drop`, `holder`: its desktop sleeps, the new server is stopped, another desktop connects and has to finish, then the first goes on.
    `quits`: its desktop is gone for good. The new server is then stopped, killed, or runs on while somebody else updates."""
    def body():
        # Last run by the version before, or the host refuses the update as older.
        case.app = {'PROBE_APP_VERSION': os.environ['PROBE_V1']}
        case.prepare()
        case.first_server()
        before = case.daemons()
        d = Desktop(case, 'a', next(NEXT) + 500, case.pairing, extra=CARRIES)
        case.desktops.append(d)
        case.connected(d, 240)
        case.ticks = -1
        helper(case, lambda: case.watch('none', 0))
        port = 2223 if cause == 'holder' else 2224
        follow_sshd(case, port)
        env = {'PROBE_APP_VERSION': os.environ['PROBE_V2'], 'ORCA_ORCAD_TEMPLATE_PATH': '/rel/template2', 'ORCA_BUN_LINUX_SERVER_URL': 'http://127.0.0.1:8099/bun2.tar.zst', 'ORCA_BUN_LINUX_SERVER_ARM64_URL': 'http://127.0.0.1:8099/bun2.tar.zst'}
        def updater(name, port, pause, action):
            who = Desktop(case, name, next(NEXT) + 500, case.pairing, port, pause, env, ('switch.cjs', action))
            case.procs.append(who.process)
            return who
        other = updater('starter', port, 'publish', 'update-anyway')
        lose_lock(case, other, 300, cause == 'drop', cause == 'quits', look=True)
        case.note('left', **update_state(case))
        if how == 'running':
            for action in ('update-anyway', 'recheck'):
                third = updater(action, None, None, action)
                wait(lambda: third.process.poll() is not None, 240)
                case.note('tried', action=action, outcome=(third.last('outcome') or third.last('fault')), **update_state(case))
        else:
            new = case.servers()[-1][1]
            os.kill(new, signal.SIGKILL if how == 'kill' else signal.SIGTERM)
            if not wait(lambda: started(new) is None, 40):
                raise RuntimeError('the new server did not stop')
            case.note('ended', pid=new, how=how)
        back = bring_up(case, d)
        soon = looked(case, 'again') if active_server(case) else {'error': 'no server'}
        time.sleep(5)
        was, servers, at = on_host(case), case.servers(), time.time()
        state = update_state(case)
        case.note('waking', at=at, back=back, servers=servers, state=state, active=state['active'], wanted=read('/rel/node2.version').strip(), sshd=list(case.sshd))
        if cause != 'quits': other.process.send_signal(signal.SIGCONT)
        time.sleep(120)
        now = on_host(case)
        case.note('woken', at=at, servers=case.servers(), changed=sorted(k for k in {*was, *now} if was.get(k) != now.get(k)), files=len(was), fence=list(case.fence), sshd=list(case.sshd),
                  active=json.loads(read(f'{case.home}/.orca-remote/orcad-active.json')).get('active'))
        last_look(case, d, before, back, soon)
    guarded(case, body)

# Past the 20 minutes after which other paths take a lock by its age, and one more try at the slow pace.
PAUSED_FOR = 1560
def fenced(case, how):
    """Another desktop starts the server that hangs and keeps its start lock: paused, over a slow line, or gone with an update's journal there."""
    def body():
        case.prepare()
        case.first_server()
        before = case.daemons()
        d = case.desktop()
        case.connected(d)
        case.stop_first()
        case.install_hang('loop-mid')
        if how in ('open', 'aged'): follow_sshd(case, 2223)
        ssh = int(os.environ.get('PROBE_SSH_PORT', '22'))
        other = Desktop(case, 'starter', next(NEXT) + 500, case.pairing, slow_line(ssh, 1.0) if how == 'slow' else 2223 if how in ('open', 'aged') else None)
        case.procs.append(other.process)
        if not wait(lambda: len(case.servers()) > 1, 240, 0.005):
            raise RuntimeError('the other desktop started no server')
        case.pid, case.began = case.servers()[1][1:3]
        case.ticks = started(case.pid)
        # Later than the launch command itself, so only the lock's own holder is left.
        time.sleep(3 if how == 'slow' else 0.5)
        if how in ('open', 'aged'): other.process.send_signal(signal.SIGSTOP)
        if how == 'aged':
            old = time.time() - 1500
            os.utime(f'{case.home}/{FENCE}/.install-lock', (old, old))
        if how == 'journal':
            case.note('journal', **case.drive('journal'))
            other.process.kill()
            time.sleep(3)
        at = time.time()
        case.fence = []
        helper(case, lambda: follow_fence(case))
        case.second_server()
        helper(case, lambda: case.watch('loop-mid', 0))
        time.sleep(1)
        token = case.fence[0][1]
        if how == 'slow':
            # The other desktop gives its lock back once it has waited out the start.
            wait(lambda: case.fence[-1][1] != token, 420, 0.05)
        else:
            time.sleep(PAUSED_FOR if how == 'open' else 480)
        until = time.time()
        case.note('fence', how=how, began=at, until=until, seen=list(case.fence), limit=540, sshd=list(case.sshd) if how in ('open', 'aged') else None,
                  lock_age=round(until - os.stat(f'{case.home}/{FENCE}/.install-lock').st_mtime) if how in ('open', 'aged') else None)
        if how in ('open', 'aged'): other.process.send_signal(signal.SIGCONT)
        if how == 'slow': other.process.kill()
        if how != 'journal':
            wait(lambda: case.node(), 600)
            soon = case.terminals('look') if case.node() else {'error': 'no Node server'}
            back = wait(lambda: case.node() and d.up(), 60)
            took = round(time.time() - until, 1)
            time.sleep(60)
            later, after = case.terminals('look'), case.processes()
            answer, typed, node = d.ask(), case.terminals('type'), case.node()
            case.note('back', ok=back, took=took, answer=answer, fence=list(case.fence))
            case.note('terminals', soon=soon, later=later, typed=typed)
            case.note('printed', **{n: read(f'{case.home}/{n}.log').splitlines() for n in ('fast', 'slow', 'screen')})
            log = f'{case.home}/.orca-remote/orcad-{NODE}/orcad.log'
            case.note('moved', seen=case.seen, daemons_before=before, daemons_after=case.daemons(), programs_before=case.programs, programs_after=after, health=(node or {}).get('health'),
                      goal_log=[l[:300] for l in (read(log) if os.path.exists(log) else '').splitlines() if '[daemon]' in l][-10:])
    guarded(case, body)

def stopped(case, how):
    """A server that is not running must stay so for ten minutes, with the desktop that used it still open."""
    def body():
        case.prepare()
        case.first_server(terminals=False)
        d = case.desktop()
        case.connected(d)
        if how == 'button':
            case.note('decommission', **case.drive('decommission'))
            open(f'{case.home}/fake/second', 'w').close()
        elif how == 'old-line':
            # A line of an earlier start that gave up, dated before this run, and a served server killed by hand: its lock stays.
            log = f'{case.slot}/orcad.log'
            lines = read(log)
            with open(log, 'w') as f:
                f.write('2027-01-01T00:00:00.000Z orcad: failed to start: error: The server did not publish its port within 60 s\n' + lines)
            os.kill(case.first, signal.SIGKILL)
            wait(lambda: started(case.first) is None, 20)
            case.note('killed', lock=os.path.exists(f'{case.data}/orcad.lock'), line='did not publish its port' in read(log))
        else:
            case.stop_first()
        if how == 'hung-killed':
            case.install_hang('loop-mid')
            case.connect(d)
            case.second_server()
            # In the middle of the check that would find it hung.
            if not wait(lambda: any(e['kind'] == 'exec' and e['what'] == 'check' and time.time() - e['t'] > 20 and not any(x['kind'] == 'exec-done' and x.get('began') == e['t'] for x in d.events) for e in d.events), 400):
                raise RuntimeError('no check was seen')
            os.kill(case.pid, signal.SIGKILL)
        if not wait(lambda: not any(s[3] for s in case.servers()), 40):
            raise RuntimeError('still running')
        number, at = len(case.servers()), time.time()
        case.note('down', servers=number, desktop_up=d.up())
        while time.time() - at < WATCH_STOPPED and not any(s[3] for s in case.servers()):
            time.sleep(1)
        case.note('still-down', watched=round(time.time() - at, 1), began=at, servers=len(case.servers()), started_since=len(case.servers()) - number, alive=[s[:2] for s in case.servers() if s[3]])
    guarded(case, body)

def in_gap(case):
    """Somebody clicks Stop between the end of a server that gave up and the start of the Node server."""
    def body():
        case.prepare()
        case.first_server(terminals=False)
        d = case.desktop()
        case.connected(d)
        case.stop_first()
        case.install_hang('gaveup')
        case.connect(d)
        case.second_server()
        helper(case, lambda: case.watch('gaveup', 0))
        if not wait(lambda: any(e['kind'] == 'console' and 'gave up its start; running the Node server' in e['text'] for e in d.events), 540):
            raise RuntimeError('never recovered')
        time.sleep(5)
        def click(name):
            before, at = case.servers(), time.time()
            d.tell('stop')
            wait(lambda: any(e['kind'] == 'stop-done' and e['began'] >= at - 0.05 for e in d.events), 240)
            time.sleep(150)
            case.note(name, at=at, before=before, done=d.last('stop-done'), after=case.servers(), ready=bool(case.node()), active=json.loads(read(f'{case.home}/.orca-remote/orcad-active.json')).get('active'))
            return d.last('stop-done')
        first = click('stop-in-gap')
        if first and first['outcome'] != 'unlinked':
            click('stop-again')
    guarded(case, body)

def lost(case):
    """A healthy server that one desktop cannot reach: every connection to its port is refused on the way."""
    def body():
        case.prepare()
        case.first_server(terminals=False)
        d = case.desktop()
        case.connected(d)
        case.ticks = started(case.pid)
        case.recorder = subprocess.Popen([sys.executable, f'{HERE}/recorder.py', str(case.pid), '100000', f'{case.dir}/raw.jsonl'])
        case.procs.append(case.recorder)
        rule = f'OUTPUT -o lo -p tcp --dport {case.port} -m owner --uid-owner {case.own.pw_uid} -j REJECT --reject-with tcp-reset'
        sh(f'iptables -I {rule}')
        if not wait(lambda: not d.up(), 150):
            raise RuntimeError('the desktop kept its connection')
        at = time.time()
        while time.time() - at < WATCH_LOST and started(case.pid) == case.ticks:
            time.sleep(1)
        same = started(case.pid) == case.ticks
        sh(f'iptables -D {rule}')
        held = round(time.time() - at, 1)
        back = wait(d.up, 330)
        case.note('kept', held=held, began=at, same=same and started(case.pid) == case.ticks, back=back, servers=len(case.servers()), answer=d.ask())
    guarded(case, body)

def slow(case, how):
    """The same one Connect, but the server that it starts works, only slowly."""
    def body():
        case.prepare()
        group = f'/sys/fs/cgroup/probe-{case.user}'
        if how == 'starved':
            case.mount = f'{case.home}/.orca'
            sh(f'install -d -m 700 {case.mount} && mount -t tmpfs -o size=256m,mode=700 tmpfs {case.mount} && chown {case.user}: {case.mount}')
            sh(f'echo +cpu > /sys/fs/cgroup/cgroup.subtree_control || true; mkdir -p {group} && echo "1000 1000000" > {group}/cpu.max')
        case.first_server(terminals=False)
        d = case.desktop()
        case.connected(d)
        case.stop_first()
        if how == 'lease':
            sh('echo 100000 > /proc/sys/fs/lease-break-time')
            holder = subprocess.Popen([sys.executable, f'{HERE}/hold_lease.py', f'{case.data}/orca-profile-index.json', '100000'])
            time.sleep(1)
            lift = holder.kill
        else:
            def lift():
                rival.kill()
                open(f'{group}/cpu.max', 'w').write('max 1000000')
            sh(f'rm -f {case.data}/orcad.lock')
        case.connect(d)
        if how == 'starved':
            if not wait(lambda: len(case.servers()) > 1, 60, 0.005):
                raise RuntimeError('no second server was started')
            case.pid = case.servers()[1][1]
            wait(lambda: os.path.exists(f'{case.data}/orcad.lock') or not case.alive(), 30, 0.002)
            for pid, _ in case.family():
                open(f'{group}/cgroup.procs', 'w').write(str(pid))
            # Shares the same 0.1% of a core: alone, a quick x64 start is over before one whole check.
            rival = subprocess.Popen(['sh', '-c', 'while :; do :; done'], user=case.own.pw_uid, group=case.own.pw_gid, extra_groups=[])
            case.procs.append(rival)
            open(f'{group}/cgroup.procs', 'w').write(str(rival.pid))
            case.note('starved', published=case.published())
        case.second_server()
        ended = wait(lambda: case.published() or started(case.pid) != case.ticks, max(1, case.began + SLOW_FOR - time.time()))
        slow_for, alive = round(time.time() - case.began, 1), started(case.pid) == case.ticks
        early = case.published()
        lift()
        done = wait(lambda: case.published() and d.up(), 330)
        case.note('slow', how=how, slow_for=slow_for, alive=alive, ended_early=ended, published_early=early, published=case.published(), same=started(case.pid) == case.ticks, up=done, servers=len(case.servers()), answer=d.ask())
    guarded(case, body)

STEPS = {'overlap': {'a': 'take,lock', 'b': 'take,moved'}, 'gone': {'a': 'moved', 'b': 'moved'}, 'busy': {'a': 'moved'}, 'stop': {'a': 'moved', 'b': 'moved'}, 'idle': {'a': 'moved', 'b': 'moved'}}
QUIET_FOR = 300
def handover(case, how):
    """A Bun server gave up. One desktop moves the host to the Node server and stops itself before it starts that server.
    `overlap`: the other desktop has the start lock for a moment just when the first one asks for it again. `busy`: somebody has it for 25 s.
    `gone`: the first desktop is killed there. `stop`: the user clicks Stop meanwhile. `idle`: the Node server runs and ends cleanly meanwhile."""
    def body():
        arm = f'/tmp/arm-{case.user}'
        case.prepare()
        case.first_server(terminals=how not in ('stop', 'idle'))
        before = case.daemons()
        for name, steps in STEPS[how].items():
            d = Desktop(case, name, next(NEXT) + 500, case.pairing, extra={'PROBE_STEPS': steps, 'PROBE_ARM': arm})
            case.desktops.append(d)
            case.connected(d)
        a, b = case.desktops[0], case.desktops[-1]
        case.stop_first()
        case.install_hang('gaveup')
        case.connect(a)
        case.second_server()
        helper(case, lambda: case.watch('gaveup', 0))
        if not wait(lambda: started(case.pid) != case.ticks, 120, 0.02):
            raise RuntimeError('the server did not give up')
        # The Connect that started it has its own last steps.
        wait(lambda: (a.last('connect-done') or {}).get('t', 0) > case.began, 2, 0.02)
        open(arm, 'w').close()
        case.note('armed', gave_up=time.time())
        stops = []
        def frozen(d, point, limit=90):
            if not wait(lambda: (d.last('paused-at') or {}).get('point') == point and read(f'/proc/{d.process.pid}/stat').rpartition(') ')[2][0] == 'T', limit, 0.005):
                raise RuntimeError(f'desktop {d.name} never came to {point}')
            lock = f'{case.home}/{FENCE}/.install-lock'
            stops.append([d.name, point, time.time(), json.loads(read(f'{case.home}/.orca-remote/orcad-active.json')).get('active') == NODE, os.path.exists(lock)])
        def go(d): d.process.send_signal(signal.SIGCONT)
        def mover():
            """Both desktops try; whoever moves the host stops itself, and nobody after that."""
            if not wait(lambda: any(d.last('paused-at') for d in case.desktops), 90, 0.005):
                raise RuntimeError('nobody moved the host')
            first = next(d for d in case.desktops if d.last('paused-at'))
            os.remove(arm)
            frozen(first, 'moved', 5)
            return first
        more = {}
        if how == 'overlap':
            frozen(a, 'take'); frozen(b, 'take')
            go(b); frozen(b, 'moved')
            go(a); frozen(a, 'lock')
            at = time.time()
            go(b)
            more['asked'] = wait(lambda: any(e['kind'] == 'exec' and e.get('takes') and e['t'] >= at for e in list(b.events)), 15, 0.005)
            time.sleep(0.5)
            go(a)
        elif how == 'busy':
            frozen(a, 'moved')
            held = []
            helper(case, lambda: held.append(case.drive('hold', '25')))
            if not wait(lambda: os.path.exists(f'{case.home}/{FENCE}/.install-lock/.orca-fence-owner'), 30, 0.02):
                raise RuntimeError('nobody took the lock')
            time.sleep(1)
            at = time.time()
            go(a)
            wait(lambda: held, 60)
            more['held'], more['asked'] = held[0], any(e['kind'] == 'exec' and at <= e['t'] <= held[0]['ended'] and (e.get('takes') or 'install-lock' in (e.get('head') or '')) for e in list(a.events))
        elif how == 'gone':
            first = mover()
            first.process.kill()
            case.desktops.remove(first)
            more['left'] = [d.name for d in case.desktops]
        elif how == 'stop':
            a = mover()
            b = next(d for d in case.desktops if d is not a)
            clicks = []
            for _ in range(3):
                clicked = time.time()
                b.tell('stop')
                wait(lambda: (b.last('stop-done') or {}).get('began', 0) >= clicked - 0.05, 240)
                clicks.append(b.last('stop-done'))
                if clicks[-1] and clicks[-1].get('outcome') == 'unlinked': break
                time.sleep(5)
            more['clicks'] = clicks
        else:
            a = mover()
            more['woke'] = case.drive('wake', '1')['wakes'][0]['outcome']
            if not wait(lambda: case.node(), 120):
                raise RuntimeError('the Node server never was ready')
            time.sleep(5)
            pid = case.node()['health']['pid']
            os.kill(pid, signal.SIGTERM)
            if not wait(lambda: started(pid) is None, 60):
                raise RuntimeError('the Node server did not stop')
            more['lock_left'] = os.path.exists(f'{case.data}/orcad.lock')
        freed = time.time()
        if how in ('stop', 'idle'):
            servers = case.servers()
            go(a)
            time.sleep(QUIET_FOR)
            case.note('quiet', how=how, freed=freed, stops=stops, more=more, before=servers, after=case.servers(), watched=round(time.time() - freed, 1), tries=len([t for t in tried(a) if t >= freed]),
                      active=json.loads(read(f'{case.home}/.orca-remote/orcad-active.json')).get('active'), seen=case.seen)
            return
        up_at = {}
        def all_up():
            if case.node():
                up_at.setdefault('node', time.time())
                for d in case.desktops:
                    if d.up(): up_at.setdefault(d.name, next(e['t'] for e in reversed(d.events) if e['kind'] == 'status'))
            return len(up_at) == len(case.desktops) + 1
        # One try at the 60 s pace, 35 s for the dead server's lock, one more try and a start.
        limit = 180
        wait(lambda: all_up() or 'node' in up_at and time.time() - up_at['node'] > 8, limit)
        soon = case.terminals('look') if case.node() else {'error': 'no Node server'}
        ok = wait(all_up, max(1, freed + limit - time.time()))
        case.note('handover', how=how, freed=freed, stops=stops, more=more, limit=limit, at=up_at, all=ok)
        time.sleep(60)
        answers = {d.name: d.ask() for d in case.desktops}
        case.note('answers', answers=answers, up={d.name: d.up() for d in case.desktops})
        last_look(case, case.desktops[0], before, ok, soon)
    guarded(case, body)

def broken(case, how):
    """A Bun server gave up and the Node server cannot start either: it ends at once (`broken`), or the host refuses each launch before anything runs (`refused`). Nobody asks for 25 minutes; then it can start again and the user clicks Connect."""
    def body():
        case.prepare()
        case.first_server(terminals=False)
        d = case.desktop()
        case.connected(d)
        case.stop_first()
        case.install_hang('gaveup')
        if how == 'broken':
            open(f'{case.home}/fake/broken', 'w').close()
        else:
            # What another start of that server would hold.
            lock = f'{case.home}/.orca-remote/orcad-{NODE}/.orcad-launch.lock.flk'
            sh(f'install -o {case.user} -m 600 /dev/null {lock}')
            holder = subprocess.Popen(['flock', '-x', lock, 'sleep', '100000'], start_new_session=True)
            case.procs.append(holder)
        case.connect(d)
        case.second_server()
        helper(case, lambda: case.watch('gaveup', 0))
        if not wait(lambda: started(case.pid) != case.ticks, 120):
            raise RuntimeError('the server did not give up')
        ended = time.time()
        sent = lambda: [e['t'] for e in list(d.events) if e['kind'] == 'exec' and e['what'] == 'start' and e['t'] > ended]
        if not wait(sent, 300):
            raise RuntimeError('the Node server was never tried')
        at = time.time()
        time.sleep(1500)
        servers, asked = case.servers(), sent()
        if how == 'broken': os.remove(f'{case.home}/fake/broken')
        else: os.killpg(holder.pid, signal.SIGKILL)
        time.sleep(330)
        case.note('given-up', how=how, sent=asked, sent_later=len(sent()) - len(asked), began=at, watched=round(time.time() - at), servers=servers, later=len(case.servers()) - len(servers), tries=len([t for t in tried(d) if t >= at]),
                  said=[[round(e['t'] - at, 1), e['text'][:160]] for e in d.events if e['kind'] == 'console' and e['t'] >= at - 60 and ('Node server' in e['text'] or 'hung start' in e['text'])])
        back = bring_up(case, d)
        case.note('back', ok=back, answer=d.ask())
    guarded(case, body)

KINDS = ('main-early', 'publish-main', 'loop-mid')
def run(row, n):
    part = row.split('_')
    if part[0] in ('before', 'new'):
        hung(Retry(row, n), part[0], part[1], int(part[2]))
    elif part[0] == 'reused':
        hung(Retry(row, n), 'before', 'gaveup', 0, reused=True)
    elif part[0] == 'late':
        hung(Retry(row, n), 'before', 'loop-mid', 0, late={'after': 5, 'before': 200}[part[1]])
    elif part[0] == 'fence':
        fenced(Retry(row, n), part[1])
    elif part[0] == 'sleep':
        asleep(Retry(row, n), part[1], part[2])
    elif part[0] == 'publish':
        updating(Retry(row, n), part[1])
    elif part[0] == 'finish':
        updating(Retry(row, n), 'quits', part[1])
    elif part[0] in ('broken', 'refused'):
        broken(Retry(row, n), part[0])
    elif part[0] == 'handover':
        handover(Retry(row, n), part[1])
    elif part[0] in ('repair', 'main'):
        reinstalled(Retry(row, n), part[1], part[2])
    elif part[0] == 'moved':
        moved_record(Retry(row, n))
    elif part[0] == 'pace':
        hung(Retry(row, n), 'before', 'loop-mid', 0, idle=1260)
    elif part[0] == 'two':
        hung(Retry(row, n), 'before', part[1], 0, ('a', 'b'))
    elif part[0] == 'stopped':
        stopped(Retry(row, n), part[1])
    elif part[0] == 'gap':
        in_gap(Retry(row, n))
    elif part[0] == 'lost':
        lost(Retry(row, n))
    elif part[0] == 'slow':
        slow(Retry(row, n), part[1])
    else:
        raise SystemExit(f'unknown row {row}')

# Rows side by side, round after round; starts are spread so that no two cases are set up at the same moment.
if __name__ == '__main__':
    for n in range(int(sys.argv[3]), int(sys.argv[3]) + int(sys.argv[2])):
        threads = []
        for row in sys.argv[1].split('+'):
            threads.append(threading.Thread(target=run, args=(row, n)))
            threads[-1].start()
            time.sleep(8)
        for t in threads:
            t.join()
