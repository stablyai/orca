#!/usr/bin/env python3
"""Alternating measurement of orcad builds that differ only in their layout list.
bench.py --work DIR --out FILE.jsonl --mode ready|cold|work --rounds N name=slot ..."""
import argparse, ctypes, json, os, platform, select, shutil, signal, subprocess, sys, tempfile, time

MAC = platform.system() == 'Darwin'
ap = argparse.ArgumentParser()
ap.add_argument('--work', required=True); ap.add_argument('--part', required=True); ap.add_argument('--out', required=True)
ap.add_argument('--mode', choices=['ready', 'cold', 'work', 'cmd'], required=True)
ap.add_argument('--rounds', type=int, required=True); ap.add_argument('--block', type=int, required=True, help='rounds between page cache refreshes, 0 for never'); ap.add_argument('arms', nargs='+')
a = ap.parse_args()
WORK = os.path.realpath(a.work)
arms = [x.split('=', 1) for x in a.arms]
arms = [(n, os.path.realpath(p)) for n, p in arms]

if MAC:
    lib = ctypes.CDLL('/usr/lib/libproc.dylib', use_errno=True)
    class TB(ctypes.Structure): _fields_ = [('n', ctypes.c_uint32), ('d', ctypes.c_uint32)]
    tb = TB(); ctypes.CDLL('/usr/lib/libSystem.dylib').mach_timebase_info(ctypes.byref(tb))
    TICK = tb.n / tb.d / 1e9

def pids_in(slot):
    out = []
    if MAC:
        n = lib.proc_listallpids(None, 0); buf = (ctypes.c_int * (n + 64))()
        n = lib.proc_listallpids(buf, ctypes.sizeof(buf)); path = ctypes.create_string_buffer(4096)
        for pid in buf[:n]:
            if lib.proc_pidpath(pid, path, 4096) > 0 and path.value.decode(errors='replace').startswith(slot + '/'):
                out.append((pid, os.path.basename(path.value.decode(errors='replace'))))
        return out
    for p in os.listdir('/proc'):
        if p.isdigit():
            try: e = os.readlink(f'/proc/{p}/exe')
            except OSError: continue
            if e.startswith(slot + '/'): out.append((int(p), os.path.basename(e)))
    return out

def usage(pid):
    """memory in KB, CPU in seconds"""
    if MAC:
        buf = (ctypes.c_uint64 * 64)()  # rusage_info_v4: 16-byte uuid, then u64 fields
        if lib.proc_pid_rusage(pid, 4, ctypes.byref(buf)) != 0: raise OSError(f'rusage {pid}')
        f = buf[2:]
        return {'cpu': (f[0] + f[1]) * TICK, 'total': f[6] / 1024, 'private': f[7] / 1024}  # resident, phys_footprint
    m = {}
    for l in open(f'/proc/{pid}/smaps_rollup'):
        k, _, v = l.partition(':')
        if v.strip().endswith('kB'): m[k] = int(v.split()[0])
    t = open(f'/proc/{pid}/stat').read().rsplit(')', 1)[1].split()
    return {'cpu': (int(t[11]) + int(t[12])) / os.sysconf('SC_CLK_TCK'), 'total': m['Pss'], 'private': m['Private_Dirty'], 'rss': m['Rss']}

def snapshot(slot, server):
    s = {'total': 0, 'private': 0, 'cpu': 0, 'procs': 0}
    for pid, name in pids_in(slot):
        if name not in ('orcad', 'orca-terminal-host'): continue
        u = usage(pid); s['procs'] += 1
        for k in ('total', 'private', 'cpu'): s[k] += u[k]
        if pid == server: s['server_total'], s['server_private'], s['server_cpu'] = u['total'], u['private'], u['cpu']
    if s['procs'] < 3 or 'server_total' not in s: raise RuntimeError(f'expected server, daemon and terminal host, got {s}')
    return s

def drop_cache():
    os.sync()
    if MAC: subprocess.run(['sudo', '-n', 'purge'], check=True)
    else: subprocess.run(['sudo', '-n', 'sh', '-c', 'echo 3 > /proc/sys/vm/drop_caches'], check=True)

def sample(name, slot, rnd, pos):
    base = tempfile.mkdtemp(prefix='s-', dir=WORK)
    home, ud, tmp, proj = (os.path.join(base, d) for d in ('home', 'ud', 'tmp', 'project'))
    for d in (home, ud, tmp, proj): os.mkdir(d, 0o700)
    env = {'PATH': '/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin', 'LANG': 'C.UTF-8', 'SHELL': '/bin/sh', 'HOME': home, 'TMPDIR': tmp,
           'ORCA_USER_DATA': ud, 'ORCA_USER_DATA_PATH': ud, 'ORCA_BACKGROUND_LAUNCH': '1', 'DO_NOT_TRACK': '1', 'ORCA_TELEMETRY_DISABLED': '1'}
    assert env['HOME'].startswith(WORK) and env['ORCA_USER_DATA'].startswith(WORK) and not pids_in(slot)
    r = {'arm': name, 'mode': a.mode, 'round': rnd, 'pos': pos, 'load': os.getloadavg()[0]}
    exe = os.path.join(slot, 'orcad')
    if a.mode == 'cold': drop_cache()
    err = open(os.path.join(base, 'err'), 'wb')
    t0 = time.monotonic()
    p = subprocess.Popen([exe, '--port', '0', '--json', '--no-pairing'], cwd=base, env=env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=err)
    try:
        out = b''
        while b'"orca_server_ready"' not in out:
            left = 90 - (time.monotonic() - t0)
            if left <= 0 or not select.select([p.stdout], [], [], left)[0]: raise RuntimeError('not ready in 90 s')
            c = os.read(p.stdout.fileno(), 65536)
            if not c: raise RuntimeError('server exited: ' + open(err.name).read()[-800:])
            out += c
        r['ready_ms'] = (time.monotonic() - t0) * 1000
        if a.mode in ('work', 'cmd'):
            def cli(*args):
                t = time.monotonic()
                q = subprocess.run([exe, '--orca-internal-child', 'cli', *args, '--json'], cwd=base, env=env, capture_output=True, timeout=90)
                if q.returncode: raise RuntimeError(f'{args}: {q.stdout[-400:]} {q.stderr[-400:]}')
                return (time.monotonic() - t) * 1000
            git = ['git', '-c', 'user.name=o', '-c', 'user.email=o@example.invalid']
            for g in (['init', '-q'], ['commit', '-q', '--allow-empty', '-m', 'x']): subprocess.run(git + g, cwd=proj, env=env, check=True)
            sel = f'path:{proj}'
        if a.mode == 'cmd':
            cli('repo', 'add', '--path', proj); time.sleep(1.5)
            quick = [['status'], ['repo', 'list'], ['worktree', 'list'], ['terminal', 'list'], ['worktree', 'show', '--worktree', sel], ['worktree', 'ps'],
                ['repo', 'show', '--repo', sel], ['repo', 'search-refs', '--repo', sel, '--query', 'ma'], ['automations', 'list'], ['project', 'list'],
                ['host', 'list'], ['workspace', 'cleanup', 'rules'], ['environment', 'list'], ['mcp', 'list']]
            r['calls'] = {' '.join(c[:2]): [] for c in quick}
            for _ in range(6):
                for c in quick: r['calls'][' '.join(c[:2])].append(cli(*c))
        if a.mode == 'work':
            time.sleep(3); r['boot'] = snapshot(slot, p.pid)
            r['covered'] = {' '.join(c[:2]): cli(*c) for c in (['status'], ['repo', 'add', '--path', proj], ['repo', 'list'], ['worktree', 'list'],
                ['terminal', 'create', '--worktree', sel, '--command', 'seq 1 20000'], ['terminal', 'list'])}
            time.sleep(3); r['after'] = snapshot(slot, p.pid)
            r['uncovered'] = {' '.join(c[:2]): cli(*c) for c in (['worktree', 'create', '--repo', sel, '--name', 'other'], ['worktree', 'show', '--worktree', sel],
                ['worktree', 'ps'], ['repo', 'show', '--repo', sel], ['repo', 'search-refs', '--repo', sel, '--query', 'ma'], ['automations', 'list'],
                ['project', 'list'], ['host', 'list'], ['workspace', 'cleanup', 'rules'], ['environment', 'list'], ['mcp', 'list'], ['diagnostics', 'memory'])}
            time.sleep(3); r['end'] = snapshot(slot, p.pid)
        r['ok'] = True
    except Exception as e:
        r['ok'] = False; r['error'] = f'{type(e).__name__}: {e}'[:1500]
    finally:
        # Only processes running from this private copy of the build.
        if p.poll() is None: p.send_signal(signal.SIGTERM if a.mode == 'work' else signal.SIGKILL)
        try: p.wait(15)
        except subprocess.TimeoutExpired: p.kill(); p.wait()
        end = time.monotonic() + 10
        while (ps := pids_in(slot)) and time.monotonic() < end:
            for pid, _ in ps:
                try: os.kill(pid, signal.SIGKILL)
                except ProcessLookupError: pass
            time.sleep(.05)
        p.stdout.close(); err.close()
        for _ in range(20):
            shutil.rmtree(base, ignore_errors=True)
            if not os.path.exists(base): break
            time.sleep(.1)
    return r

def refresh(order):
    """Which pages lie together in memory is decided when a file is written or read in, then kept, so read every build in anew the same way."""
    if a.block: drop_cache()
    for name, slot in order:
        w = sample(name, slot, -1, 0)
        if not w['ok']: sys.exit(f'warm-up of {name} failed: {w["error"]}')

with open(a.out, 'a') as f:
    f.write(json.dumps({'plan': a.mode, 'part': a.part, 'rounds': a.rounds, 'block': a.block, 'arms': [n for n, _ in arms], 'machine': platform.machine(), 'system': platform.system(),
                        'size': {n: os.path.getsize(os.path.join(s, 'orcad')) for n, s in arms}}) + '\n')
    for rnd in range(a.rounds):
        k = rnd % len(arms); order = arms[k:] + arms[:k]
        if (rnd // len(arms)) % 2: order = order[::-1]
        if rnd == 0 or (a.block and rnd % a.block == 0):
            b = (rnd // a.block if a.block else 0) % len(arms); refresh(arms[b:] + arms[:b])
        for pos, (name, slot) in enumerate(order):
            f.write(json.dumps(sample(name, slot, rnd, pos)) + '\n'); f.flush()
