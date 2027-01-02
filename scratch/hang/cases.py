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
              for k in [*FILES, 'publish', 'publish-main']])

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

def slow(case, prepare, checks=2):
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
        for _ in range(checks):
            if not case.alive() or case.published():
                break
            case.check()
        early = case.published()
        lift()
        done = wait(lambda: case.published() or not case.alive(), 300)
        case.note('outcome', published=case.published(), before_lift=early, alive=case.alive(), after=round(time.time() - started, 1), settled=done,
                  daemon=case.daemon() if case.alive() else None)
    guarded(case, body)

def on_slow_disk(kind, delay_ms):
    def prepare(case):
        at, slowly = media.slow_disk(case.user, delay_ms)
        case.data = f'{at}/data'
        put_big(case, case.data) if kind == 'read' else put_old(case, case.data)
        sh(f'chmod 700 {case.data}')
        slowly()
        return lambda: sh(f'dmsetup suspend {case.user}; dmsetup reload {case.user} --table "$(dmsetup table {case.user} | awk \'{{$NF=0; print}}\')"; dmsetup resume {case.user}')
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
            put_old(case, f'{backing}/data')
        port, stall = media.relay(2049 if fs == 'nfs' else int(os.environ['PROBE_SSH_PORT']), delay_ms, rate)
        if fs == 'nfs':
            at = media.nfs(case.user, backing, port)
        else:
            at = f'/media-probe/{case.user}'
            sh(f'mkdir -p {at}')
            media.sshfs(at, case.user, backing, port)
        sh('sync; echo 3 > /proc/sys/vm/drop_caches')
        case.data = f'{at}/data'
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
    sh(f'echo +cpu > /sys/fs/cgroup/cgroup.subtree_control || true; mkdir -p {group} && echo "2000 1000000" > {group}/cpu.max')
    def catch():
        for pid, _ in case.family():
            open(f'{group}/cgroup.procs', 'w').write(str(pid))
        case.note('starved', cpu_max=read(f'{group}/cpu.max').strip(), at_age=round(case.age(), 2))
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
    'disk-read': on_slow_disk('read', 300),
    'disk-upgrade': on_slow_disk('upgrade', 300),
    'nfs-read': on_network('nfs', 'read', 10, 350_000),
    'sshfs-read': on_network('sshfs', 'read', 10, 350_000),
    'nfs-outage': on_network('nfs', 'outage', 0, 3_000_000, stall_after=15),
    'sshfs-outage': on_network('sshfs', 'outage', 0, 3_000_000, stall_after=15),
    'sshfs-small': on_network('sshfs', 'small', 1500, 0),
    'nfs-small': on_network('nfs', 'small', 1500, 0),
    'sshfs-upgrade': on_network('sshfs', 'upgrade', 10, 350_000),
    'tmpfs-starved': starved,
    'lock-lease': lease,
}

def group_slow(round_, names):
    jobs = [lambda k=k: slow(Case(f'slow-{k}-{round_}', kind=k, expect='KEPT'), SLOW[k]) for k in names]
    for i in range(0, len(jobs), 4):
        together(jobs[i:i + 4])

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
            case.check()
        if not lose_file:
            case.note('leave', **case.drive('leave'))
            time.sleep(125)
            case.note('idle-window', seconds=120)
    guarded(case, body)

def unreadable(case):
    """Hides the counters the way the kernel does for a process that may not be dumped."""
    out = sh(f"gdb -p {case.pid} -batch -nx -iex 'set auto-load no' -ex 'p ((int(*)(int,long,long,long,long))prctl)(4,0,0,0,0)' -ex detach 2>&1 | tail -n 4", check=False)
    case.note('hide-io', out=out[-300:], io_ok=case.io_readable())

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

Case.on_launch = None
group, rounds = sys.argv[1], int(sys.argv[2])
if group.startswith('slow'):
    make_big_profile()
elif group == 'healthy':
    make_big_profile()
names = list(SLOW)
for round_ in range(1, rounds + 1):
    if group == 'hang':
        group_hang(round_)
    elif group == 'fs':
        group_fs(round_)
    elif group == 'slow':
        group_slow(round_, sys.argv[3].split(',') if len(sys.argv) > 3 else names)
    elif group == 'healthy':
        group_healthy(round_)
        group_bounded(round_)
