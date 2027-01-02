"""Runs one group of cases: python3 cases.py <group> <rounds>. Prints no verdicts; judge.py reads the raw files."""
import sys, threading, traceback
from lab import *
import media

MIN_AGE = 180

def wait(until, limit, step=0.5):
    end = time.time() + limit
    while time.time() < end:
        if until():
            return True
        time.sleep(step)
    return bool(until())

def guarded(case, body):
    try:
        body()
    except Exception as error:
        case.note('fault', error=repr(error)[:500], where=traceback.format_exc()[-500:])
    finally:
        try:
            case.stop()
        except Exception as error:
            case.note('fault', error='stop: ' + repr(error)[:300])

def together(jobs):
    threads = [threading.Thread(target=j) for j in jobs]
    for t in threads:
        t.start()
    for t in threads:
        t.join()

# ---- 1. hangs ------------------------------------------------------------
FILES = {
    'main-early': 'orca-profile-index.json',
    'main-late': 'host-account-launch-env.json',
    'loop-early': 'cli/bin/orca',
    'loop-mid': 'profiles/local-default/orca-worktree-removals.json',
    'loop-rpc': 'host-installation.json',
}

def hang(case, kind, checks=2, after=None):
    def body():
        case.install()
        pipe = None
        if kind in FILES:
            silent_fifo(case, FILES[kind])
        else:
            pipe = full_pipe(f'/run/probe-{case.user}', case.own)
        case.launch(f'/run/probe-{case.user}' if pipe else None)
        time.sleep(25)
        if kind == 'publish-main':
            block_main_thread(case)
            time.sleep(2)
        case.note('hanging', alive=case.alive(), published=case.published(), main=case.main_thread(), daemon=case.daemon(),
                  family=[a[-70:].replace(case.home, '~') for _, a in case.family()])
        if after:
            after(case)
        wait(lambda: case.age() > MIN_AGE + 1, 200)
        for _ in range(checks):
            at = time.time()
            case.check()
            # The raw numbers cover 120 s even when the check ends sooner.
            time.sleep(max(0, 126 - (time.time() - at)))
    guarded(case, body)

def group_hang(round_):
    together([lambda k=k: hang(Case(f'hang-{k}-{round_}', kind=k, expect='FOUND'), k)
              for k in [*FILES, *([] if SERVER == 'patched' else ['publish']), 'publish-main']])

# ---- 3. the lock refresh on other file systems ----------------------------
def places(round_):
    n = lambda x: f'{x}{round_}'
    yield 'ext4', lambda: media.image(n('ext4'), 'mkfs.ext4 -q -F')
    yield 'ext4nojournal', lambda: media.image(n('ext4nj'), 'mkfs.ext4 -q -F -O ^has_journal')
    yield 'xfs', lambda: media.image(n('xfs'), 'mkfs.xfs -q -f')
    yield 'btrfs', lambda: media.image(n('btrfs'), 'mkfs.btrfs -q -f')
    yield 'tmpfs', lambda: media.tmpfs(n('tmpfs'))
    yield 'overlay', lambda: media.overlay(n('overlay'))
    yield 'nfs', lambda: media.nfs(n('nfs'), f'/srv/{n("nfs")}')

def group_fs(round_):
    jobs = []
    for name, make in places(round_):
        try:
            root = make()
        except Exception as error:
            Case(f'fs-{name}-{round_}', kind=name).note('fault', error='mount: ' + repr(error)[:500])
            continue
        case = Case(f'fs-{name}-{round_}', home_root=root, kind=name, expect='FOUND')
        case.note('place', fs=sh(f'stat -f -c %T {root}').strip(), mount=sh(f'findmnt -no FSTYPE,OPTIONS {root}').strip())
        jobs.append(lambda c=case: hang(c, 'loop-mid'))
    together(jobs)

# ---- 2. slow but working ---------------------------------------------------
TEMPLATE = '/template-probe'

def make_big_profile(megabytes=200):
    """A real server upgrades the large single-file profile once; what it leaves is the large current profile."""
    case = Case('template')
    case.install()
    sh(f'mkdir -p {TEMPLATE} && python3 {HERE}/make_profile.py {TEMPLATE}/orca-data.json {megabytes}')
    sh(f'cp {TEMPLATE}/orca-data.json {case.data}/ && chown {case.user}: {case.data}/orca-data.json')
    case.launch()
    ok = wait(case.published, 120)
    time.sleep(3)
    os.kill(case.pid, signal.SIGTERM)
    wait(lambda: not case.alive(), 60)
    sh(f'pkill -KILL -u {case.user}', check=False)
    time.sleep(1)
    sh(f'mkdir -p {TEMPLATE}/big && cd {case.home} && tar -cf - --exclude=daemon --exclude="*.sock" --exclude=orcad.lock --exclude=.profile-state-access'
       f' --exclude="*.sqlite-export*" --exclude="*pre-migration*" --exclude="*.backup.*" --exclude=orca-data.json .orca .orca-data | tar -xf - -C {TEMPLATE}/big')
    case.note('template', published=ok, files=sh(f'cd {TEMPLATE}/big && find . -type f -size +1M -printf "%s %P\\n"').splitlines())
    case.stop()

def put_big(case, data_at=None):
    target = data_at or case.data
    sh(f'mkdir -p {target} && cp -r {TEMPLATE}/big/.orca {case.home}/ && cp -r {TEMPLATE}/big/.orca-data/. {target}/ && chown -R {case.user}: {case.home}/.orca {target}')

def put_old(case, target):
    sh(f'mkdir -p {target} && cp {TEMPLATE}/orca-data.json {target}/ && chown -R {case.user}: {target} && chmod 700 {target}')

SLOW_FOR = 430

def slow(case, prepare):
    """Watches while the start is slow, then takes the slowness away: a start that was working must now publish."""
    def body():
        case.install()
        lift = prepare(case)
        started = time.time()
        case.launch()
        if case.on_launch:
            case.on_launch()
        wait(lambda: not case.alive() or case.published() or case.age() > MIN_AGE + 1, 220)
        case.note('before-checks', alive=case.alive(), published=case.published(), after=round(time.time() - started, 1))
        while case.alive() and not case.published() and case.age() < SLOW_FOR:
            at = time.time()
            case.check()
            time.sleep(max(0, 30 - (time.time() - at)))
        early = case.published()
        lift()
        done = wait(lambda: case.published() or not case.alive(), 300)
        case.note('outcome', published=case.published(), before_lift=early, alive=case.alive(), after=round(time.time() - started, 1), settled=done,
                  daemon=case.daemon() if case.alive() else None)
    guarded(case, body)

def on_slow_disk(kind, read_ms, write_ms):
    def prepare(case):
        at, slowly, lift = media.slow_disk(case.user, read_ms, write_ms)
        case.data, case.mount = f'{at}/data', at
        put_big(case, case.data) if kind == 'read' else put_old(case, case.data)
        sh(f'chmod 700 {case.data}')
        slowly()
        case.note('place', fs='ext4 on dm-delay', read_ms=read_ms, write_ms=write_ms)
        return lift
    return prepare

def on_network(fs, kind, delay_ms, rate, stall_after=None):
    def prepare(case):
        backing = f'/srv/{case.user}'
        if kind == 'small':
            sh(f'mkdir -p {backing} && mount -t tmpfs -o size=64m tmpfs {backing}')
        sh(f'mkdir -p {backing}/data && chown {case.user}: {backing} {backing}/data && chmod 700 {backing}/data')
        if kind in ('read', 'outage'):
            put_big(case, f'{backing}/data')
        elif kind == 'upgrade':
            put_old(case, f'{backing}/data/profiles/local-default' if fs == 'sshfs' else f'{backing}/data')
            if fs == 'sshfs':
                sh(f'cp {TEMPLATE}/big/.orca-data/orca-profile-index.json {backing}/data/')
        port, stall = media.relay(2049 if fs == 'nfs' else int(os.environ['PROBE_SSH_PORT']), delay_ms, rate)
        if fs == 'nfs':
            at = media.nfs(case.user, backing, port)
        else:
            # The server cannot make its sockets on sshfs, so only its profiles are there; the rest stays local.
            at = f'{case.data}/profiles'
            sh(f'cp -a {backing}/data/. {case.data}/ && rm -rf {at} && install -d -m 700 -o {case.user} {at}')
            sh(f'mkdir -p {backing}/data/profiles && chown -R {case.user}: {backing}/data {case.data}')
            media.sshfs(case, at, f'{backing}/data/profiles', port)
        sh('sync; echo 3 > /proc/sys/vm/drop_caches')
        case.data, case.mount = f'{at}/data' if fs == 'nfs' else case.data, at
        case.note('place', fs=sh(f'findmnt -no FSTYPE {at}').strip(), delay_ms=delay_ms, rate=rate, stall_after=stall_after)
        if stall_after is not None:
            case.on_launch = lambda: threading.Timer(stall_after, lambda: (open(stall, 'w').close(), case.note('network-gone'))).start()
        def lift():
            open(stall + '.fast', 'w').close()
            if os.path.exists(stall):
                os.unlink(stall)
        return lift
    return prepare

def starved(case):
    """An overloaded host: the whole start gets a tiny share of one core; its data is in memory."""
    at = media.tmpfs(case.user, '256m')
    case.data = f'{at}/data'
    sh(f'install -d -m 700 -o {case.user} {case.data}')
    group = f'/sys/fs/cgroup/probe-{case.user}'
    sh(f'echo +cpu > /sys/fs/cgroup/cgroup.subtree_control || true; mkdir -p {group} && echo "1000 1000000" > {group}/cpu.max')
    def catch():
        # Once it holds its lock: before that, its own start check gives up after about 90 s and the server exits.
        wait(lambda: os.path.exists(f'{case.data}/orcad.lock') or not case.alive(), 30, 0.002)
        for pid, _ in case.family():
            open(f'{group}/cgroup.procs', 'w').write(str(pid))
        case.note('starved', cpu_max=read(f'{group}/cpu.max').strip(), at_age=round(case.age(), 2), published=case.published())
    case.on_launch = catch
    return lambda: open(f'{group}/cpu.max', 'w').write('max 1000000')

def lease(case):
    """Another process holds a lock on a file the start needs."""
    put_big(case)
    sh('echo 100000 > /proc/sys/fs/lease-break-time')
    holder = subprocess.Popen([sys.executable, f'{HERE}/hold_lease.py', f'{case.data}/orca-profile-index.json', '100000'])
    time.sleep(1)
    return holder.kill

SLOW = {
    'disk-read': on_slow_disk('read', 80, 80),
    'disk-upgrade': on_slow_disk('upgrade', 10, 2500),
    'nfs-read': on_network('nfs', 'read', 10, 350_000),
    'nfs-upgrade': on_network('nfs', 'upgrade', 10, 1_500_000),
    'nfs-outage': on_network('nfs', 'outage', 0, 3_000_000, stall_after=15),
    'nfs-small': on_network('nfs', 'small', 1500, 0),
    'sshfs-read': on_network('sshfs', 'read', 10, 350_000),
    'sshfs-upgrade': on_network('sshfs', 'upgrade', 10, 1_500_000),
    'sshfs-outage': on_network('sshfs', 'outage', 0, 3_000_000, stall_after=15),
    'sshfs-small': on_network('sshfs', 'small', 1500, 0),
    'sshfs-small4': on_network('sshfs', 'small', 4000, 0),
    'tmpfs-starved': starved,
    'lock-lease': lease,
}

def group_slow(round_, names):
    """'+' joins kinds that run side by side. Never two NFS mounts at once: the kernel would send both through one relay."""
    for batch in names:
        kinds = batch.split('+')
        assert sum(k.startswith('nfs') for k in kinds) < 2
        together([lambda k=k: slow(Case(f'slow-{k}-{round_}', kind=k, expect='KEPT'), SLOW[k]) for k in kinds])

def group_bounded(round_):
    """Waits that the product ends by itself: how long do they last?"""
    def sqlite_lock():
        case = Case(f'bounded-sqlite-{round_}', kind='sqlite-lock')
        def body():
            case.install()
            put_big(case)
            holder = subprocess.Popen(['sqlite3', f'{case.data}/profiles/local-default/profile-state.db'], stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, text=True)
            holder.stdin.write('PRAGMA locking_mode=EXCLUSIVE;\nBEGIN EXCLUSIVE;\n')
            holder.stdin.flush()
            time.sleep(1)
            at = time.time()
            case.launch()
            wait(lambda: not case.alive() or case.published(), 240)
            case.note('bounded', alive=case.alive(), published=case.published(), after=round(time.time() - at, 1))
            holder.kill()
        guarded(case, body)
    def no_network():
        case = Case(f'bounded-nonet-{round_}', kind='no-network')
        def body():
            case.install()
            sh(f'iptables -I OUTPUT -m owner --uid-owner {case.user} ! -o lo -j DROP')
            at = time.time()
            case.launch()
            wait(lambda: not case.alive() or case.published(), 240, 0.1)
            case.note('bounded', alive=case.alive(), published=case.published(), after=round(time.time() - at, 1))
        guarded(case, body)
    together([sqlite_lock, no_network])

# ---- 4. healthy, and proof that the check can answer ------------------------
def healthy(case, lose_file):
    def body():
        case.install()
        case.launch()
        if not wait(case.published, 60):
            raise RuntimeError('healthy server did not publish')
        wait(lambda: case.age() > MIN_AGE + 1, 200)
        if lose_file:
            sh(f'mv {case.slot}/.orcad-readiness {case.slot}/readiness-kept')
        for _ in range(3 if not lose_file else 2):
            at = time.time()
            case.check()
            time.sleep(max(0, 126 - (time.time() - at)))
        if not lose_file:
            case.note('leave', **case.drive('leave'))
    guarded(case, body)

def unreadable(case):
    """Hides the counters the way the kernel does for a process that may not be dumped."""
    out = sh(f"gdb -p {case.pid} -batch -nx -iex 'set auto-load no' -ex 'p ((int(*)(int,long,long,long,long))prctl)(4,0,0,0,0)' -ex detach 2>&1 | tail -n 4", check=False)
    case.note('hide-io', out=out[-300:], **case.io_state())

def leave(case):
    def body():
        case.install()
        silent_fifo(case, FILES['loop-mid'])
        case.launch()
        wait(lambda: case.age() > MIN_AGE + 1, 200)
        case.note('leave', **case.drive('leave'), alive=case.alive())
    guarded(case, body)

def group_healthy(round_):
    together([
        lambda: healthy(Case(f'healthy-{round_}', kind='healthy', expect='KEPT-PUBLISHED'), False),
        lambda: healthy(Case(f'healthy-nofile-{round_}', kind='healthy-nofile', expect='INFO'), True),
        lambda: hang(Case(f'unreadable-{round_}', kind='unreadable', expect='CANNOT-ANSWER'), 'loop-mid', 1, unreadable),
        lambda: leave(Case(f'leave-{round_}', kind='leave-hung', expect='LEFT')),
    ])

def trace(round_):
    """Not counted: which calls of a late hang and of a healthy server raise the counters."""
    def body(case, pipe):
        case.install()
        if pipe:
            full_pipe(f'/run/probe-{case.user}', case.own)
        case.launch(f'/run/probe-{case.user}' if pipe else None)
        wait(lambda: case.age() > MIN_AGE, 200)
        pids = ' '.join(f'-p {p}' for p, a in case.family() if 'orca-terminal-host' not in a)
        sh(f'timeout 130 strace -f -tt -y -s 48 -e trace=!futex,epoll_wait,epoll_pwait,epoll_pwait2,mprotect,madvise,gettid,munmap,mmap -o {case.dir}/strace.txt {pids}', check=False)
    def one(name, pipe):
        case = Case(f'trace-{name}-{round_}', kind='trace')
        guarded(case, lambda: body(case, pipe))
    together([lambda: one('publish', True), lambda: one('healthy', False)])

# ---- 5. from a Bun server that never publishes to a working Node server ---------
def moved(case, how, limit):
    """A served run with a terminal, a clean stop, then only the desktop's own retries against a Bun server that always hangs.
    `exit`: full output pipe, the server ends itself. `main`: the same with its main thread stuck, so it cannot.
    `plain`, `update`: no failure at all, the record simply names the Node server or another Bun build, as today's moves and updates do.
    `loop`: a start file that never opens; taken away once the Bun process is gone, or the Node server would read it too."""
    case.data = f'{case.home}/.orca'
    def body():
        case.install()
        if how in ('exit', 'main'):
            full_pipe(f'/run/probe-{case.user}', case.own)
        sh(f'install -d -o {case.user} {case.home}/fake')
        with open(f'{case.home}/fake/nohup', 'w') as f:
            f.write(f'#!/bin/sh\n[ -e ~/block ] && case "$1" in *{BUN}*) exec /usr/bin/nohup "$@" > /run/probe-{case.user};; esac\nexec /usr/bin/nohup "$@"\n')
        with open(f'{case.home}/.bashrc', 'w') as f:
            f.write(f'{QUIET}export PATH={case.home}/fake:$PATH\n')
        sh(f'chmod 755 {case.home}/fake/nohup; chown {case.user}: {case.home}/.bashrc')
        case.note('pair', **case.drive('pair'))
        case.note('first', **case.drive('wake', '1'))
        bun_pid = f'{case.slot}/.orcad-pid'
        first = case.pid = int(read(bun_pid))
        # The desktop keeps the pairing it got first, whatever server answers later. Not printed.
        pairing = f'/tmp/pairing-{case.user}'
        with open(pairing, 'w') as f:
            f.write(next(json.loads(l)['pairing']['url'] for l in read(f'{case.slot}/.orcad-readiness').splitlines() if 'orca_server_ready' in l))
        # A desktop signs in right after pairing. A pairing nobody has used is dropped by the next server that starts.
        case.note('signed-in-first', **case.drive('signin', pairing))
        sh(f'cp {HERE}/terminals.py /tmp/terminals.py; chmod 755 /tmp/terminals.py')
        def ask(what):
            out = sh(f"runuser -u {case.user} -- env HOME={case.home} python3 /tmp/terminals.py {case.data} {what} 2>&1", check=False)
            return json.loads(out.split('TERMINALS ', 1)[1]) if 'TERMINALS ' in out else {'error': out[-900:]}
        opened = ask('open')
        case.note('terminal', **opened)
        # The shells, the programs in front of them, and whatever holds them: same PID and start time, or it is another process.
        def processes():
            found = {}
            for line in sh(f'ps -u {case.user} -o pid=,args=').splitlines():
                pid, args = line.strip().split(None, 1)
                name = next((n for n in ('count.py fast', 'count.py slow', 'screen.py') if n in args), None) or next((f'shell {k}' for k, v in opened['shells'].items() if str(v) == pid), None)
                if name:
                    found[name] = [int(pid), int(read(f'/proc/{pid}/stat').rpartition(') ')[2].split()[19])]
            return found
        programs = processes()
        daemons = lambda: [int(l.split()[0]) for l in sh(f'ps -u {case.user} -o pid=,args=').splitlines() if 'daemon-entry' in l]
        before = daemons()
        os.kill(case.pid, signal.SIGTERM)
        wait(lambda: not case.alive(), 40)
        case.note('stopped', alive=case.alive(), lock=os.path.exists(f'{case.data}/orcad.lock'), daemons=daemons())
        late = f"{case.data}/{FILES['loop-mid']}"
        if how == 'loop':
            sh(f'rm -f {late}')
            silent_fifo(case, FILES['loop-mid'])
        elif how in ('exit', 'main'):
            open(f'{case.home}/block', 'w').close()
        goal = NODE
        if how == 'update':
            other = one(f'{REL}/patched/*/orcad')
            goal = read(f'{other}/.version').strip()
            sh(f'cp -r {other} "{case.home}/.orca-remote/orcad-{goal}" && chown -R {case.user}: "{case.home}/.orca-remote/orcad-{goal}"')
        if how in ('plain', 'update'):
            case.note('activate', **case.drive('activate', goal))
        seen, touched, stop, stuck = [], [], threading.Event(), {}
        def watch():
            last = None
            while not stop.is_set():
                try: pid = int(read(bun_pid))
                except (OSError, ValueError): pid = None
                try: up = pid != first and read(f'/proc/{pid}/stat').rpartition(') ')[2][0] != 'Z'
                except OSError: up = False
                try: lock = json.loads(read(f'{case.data}/orcad.lock')).get('pid')
                except (OSError, ValueError): lock = None
                try: at = round(os.stat(f'{case.data}/orcad.lock').st_mtime, 1)
                except OSError: at = None
                if not touched or touched[-1][1] != at: touched.append([round(time.time(), 1), at])
                now = (pid, bool(up), lock, tuple(daemons()))
                if now != last:
                    seen.append([round(time.time(), 1), *now]); last = now
                if up:
                    case.pid = pid
                    stuck.setdefault(pid, time.time())
                    if how == 'main' and stuck[pid] and time.time() - stuck[pid] > 25:
                        stuck[pid] = 0
                        block_main_thread(case)
                elif how == 'loop' and stuck and os.path.islink(late):
                    os.unlink(late)
                time.sleep(0.5)
        watcher = threading.Thread(target=watch); watcher.start()
        answer = case.drive('client', str(limit + 60), pairing)
        ended = time.time()
        # Early enough for the last 1000 lines of the fast printer to reach back before a handover.
        soon = ask('look')
        time.sleep(60)
        stop.set(); watcher.join()
        later, after = ask('look'), processes()
        again = case.drive('client', '60', pairing)
        now = daemons()
        typed = ask('type')
        printed = {n: read(f'{case.home}/{n}.log').splitlines() for n in ('fast', 'slow', 'screen')}
        case.note('client', **answer)
        case.note('client-later', **{k: again.get(k) for k in ('total', 'answers', 'shown', 'error')})
        case.note('terminals', soon=soon, later=later, typed=typed)
        case.note('printed', **printed)
        case.note('moved', how=how, goal=goal, limit=limit, ended=ended, seen=seen, lock_written=touched, daemons_before=before, daemons_after=now,
                  programs_before=programs, programs_after=after, log=[l for l in case.log_tail(400) if 'publish' in l or 'shutdown' in l or 'without stopping' in l][-12:],
                  goal_log=[l[:300] for l in read(f'{case.home}/.orca-remote/orcad-{goal}/orcad.log').splitlines() if '[daemon]' in l][-10:])
    guarded(case, body)

EXIT_LIMIT, HUNG_LIMIT = 300, 480

def group_exit(round_):
    together([lambda i=i: moved(Case(f'giveup-{round_}{i}', kind='giveup', expect='MOVED'), 'exit', EXIT_LIMIT) for i in 'ab'])

def group_recover(round_):
    together([lambda h=h: moved(Case(f'recover-{h}-{round_}', kind='recover-' + h, expect='MOVED'), h, HUNG_LIMIT) for h in ('main', 'loop')])

def group_control(round_):
    """The same terminals through a move and an update without any failure: what happens today."""
    together([lambda h=h: moved(Case(f'control-{h}-{round_}', kind='control-' + h, expect='MOVED'), h, EXIT_LIMIT) for h in ('plain', 'update')])

# ---- 6. a publish that is slow for a good reason must never end in an exit -----------
HOLD = 90

def answers(case):
    """Any HTTP reply at the port the server published."""
    for line in read(f'{case.slot}/.orcad-readiness').splitlines():
        if 'orca_server_ready' in line:
            port = json.loads(line)['boundEndpoint'].rsplit(':', 1)[1]
            return sh(f'curl -s -m 20 -o /dev/null -w "%{{http_code}}" http://127.0.0.1:{port}/', check=False)
    return None

def group_of(case):
    at = f'/sys/fs/cgroup/probe-{case.user}'
    sh(f'echo +cpu > /sys/fs/cgroup/cgroup.subtree_control || true; mkdir -p {at}')
    for pid, _ in case.family():
        open(f'{at}/cgroup.procs', 'w').write(str(pid))
    return at

def paused(case, how):
    """Takes the whole time away for HOLD seconds, as a debugger, a suspended machine or a starved host does."""
    if how == 'stop':
        os.kill(case.pid, signal.SIGSTOP)
        return lambda: os.kill(case.pid, signal.SIGCONT)
    at = group_of(case)
    if how == 'freeze':
        open(f'{at}/cgroup.freeze', 'w').write('1')
        return lambda: open(f'{at}/cgroup.freeze', 'w').write('0')
    # The step needs under 10 ms of CPU, so 1 ms per second alone ends too soon: endless loops share it.
    hogs = [subprocess.Popen(['sh', '-c', 'while :; do :; done']) for _ in range(30)]
    for hog in hogs:
        open(f'{at}/cgroup.procs', 'w').write(str(hog.pid))
    open(f'{at}/cpu.max', 'w').write('1000 1000000')
    def lift():
        for hog in hogs:
            hog.kill()
        open(f'{at}/cpu.max', 'w').write('max 1000000')
    return lift

def outbid(case):
    """Every core full of ordinary loops, and the server at the lowest class there is: it gets what they leave."""
    at = group_of(case)
    hogs = [subprocess.Popen(['sh', '-c', 'while :; do :; done']) for _ in range(32 * os.cpu_count())]
    for hog in hogs:
        open(f'{at}/cgroup.procs', 'w').write(str(hog.pid))
    for pid, _ in case.family():
        sh(f'chrt --idle -a -p 0 {pid}', check=False)
    return lambda: [hog.kill() for hog in hogs]

def keep(case, how):
    """Freezes the terminal daemon as the server starts to publish: its self-test then takes its full 3 s. The trouble starts inside them."""
    def body():
        case.install()
        stall = None
        if how == 'nfs':
            backing = f'/srv/{case.user}'
            sh(f'mv {case.home}/.orca-remote {backing}')
            port, stall = media.relay(2049)
            case.mount = media.nfs(case.user, backing, port, ',sync')
            sh(f'ln -s {case.mount} {case.home}/.orca-remote && chown -h {case.user}: {case.home}/.orca-remote && chown {case.user}: {case.mount} && chmod 700 {case.mount}')
        caught, over, lift = {}, threading.Event(), None
        def catch():
            daemon, until = None, time.time() + 120
            while time.time() < until and not over.is_set():
                if daemon is None:
                    for path in glob.glob(f'{case.data}/daemon/daemon-v*.pid'):
                        try: daemon = json.loads(read(path)).get('pid')
                        except (OSError, ValueError): pass
                elif os.path.exists(f'{case.data}/orca-runtime.json'):
                    os.kill(daemon, signal.SIGSTOP)
                    caught.update(at=time.time(), daemon=daemon)
                    return
                time.sleep(0.001)
        watcher = threading.Thread(target=catch); watcher.start()
        try:
            case.launch()
            watcher.join()
            if not caught:
                raise RuntimeError('the publish step was not caught')
            if how not in ('starve', 'busy'):
                time.sleep(max(0, caught['at'] + 1 - time.time()))
            begun = case.published()
            at, before = time.time(), case.main_thread()
            if how == 'nfs':
                open(stall, 'w').close()
                lift = lambda: os.unlink(stall)
            elif how == 'busy':
                lift = outbid(case)
            else:
                lift = paused(case, how)
            if how in ('starve', 'busy'):
                # Until it published or 300 s: the load itself must not end it.
                wait(lambda: case.published() or not case.alive(), 300)
            else:
                time.sleep(4)
                during = case.main_thread() if how == 'nfs' else None
                case.note('during', main=during)
                time.sleep(HOLD - 4)
            held = time.time() - at
            lift(); lift = None
            done = wait(lambda: case.published() or not case.alive(), 120, 0.1)
            shown = time.time() - at
            os.kill(caught['daemon'], signal.SIGCONT)
            time.sleep(75)
            case.note('kept', how=how, step='publish', caught_ago=round(at - caught['at'], 2), published_before=begun, held=round(held, 1), published=case.published(), published_after=round(shown, 1), settled=done,
                      alive=case.alive(), answers=answers(case) if case.published() else None, main_before=before, log=[l for l in case.log_tail(60) if 'did not publish' in l])
        finally:
            over.set()
            if lift:
                lift()
    guarded(case, body)

def abused(case):
    """A published server through the same three troubles, one after the other."""
    def body():
        case.install()
        case.launch()
        if not wait(case.published, 60):
            raise RuntimeError('healthy server did not publish')
        for how in ('stop', 'freeze', 'starve'):
            lift = paused(case, how)
            time.sleep(HOLD)
            lift()
            time.sleep(10)
            case.note('kept', how=how, published_before=False, held=HOLD, published=case.published(), alive=case.alive(), answers=answers(case))
    guarded(case, body)

def group_keep(round_):
    together([*[lambda h=h: keep(Case(f'keep-{h}-{round_}', kind=h, expect='KEPT'), h) for h in ('stop', 'freeze', 'starve', 'nfs')],
              lambda: abused(Case(f'keep-healthy-{round_}', kind='healthy', expect='KEPT'))])
    keep(Case(f'keep-busy-{round_}', kind='busy', expect='KEPT'), 'busy')

def hardened(case):
    """Not judged: does the check still answer when the host hides kernel addresses and other people's processes?"""
    def body():
        case.install()
        silent_fifo(case, FILES['loop-mid'])
        case.launch()
        wait(lambda: case.age() > MIN_AGE + 1, 200)
        sh('sysctl -qw kernel.kptr_restrict=2')
        case.check()
        sh('mount -o remount,hidepid=2 /proc')
        case.check()
        sh('mount -o remount,hidepid=0 /proc; sysctl -qw kernel.kptr_restrict=1')
    guarded(case, body)

Case.on_launch = None
group, rounds = sys.argv[1], int(sys.argv[2])
if group == 'hard':
    hardened(Case('hardened-1', kind='hardened', expect='INFO'))
if group.startswith('slow'):
    make_big_profile()
elif group == 'healthy':
    make_big_profile()
for round_ in range(1, rounds + 1):
    if group == 'hang':
        group_hang(round_)
    elif group == 'keep':
        group_keep(round_)
    elif group == 'starve':
        keep(Case(f'keep-starve-{round_}', kind='starve', expect='KEPT'), 'starve')
    elif group == 'exit':
        group_exit(round_)
    elif group == 'control':
        group_control(round_)
    elif group == 'recover':
        group_recover(round_)
    elif group == 'fs':
        group_fs(round_)
    elif group == 'slow':
        group_slow(round_, sys.argv[3].split(','))
    elif group == 'healthy':
        group_healthy(round_)
        group_bounded(round_)
        if round_ == 1:
            trace(round_)
