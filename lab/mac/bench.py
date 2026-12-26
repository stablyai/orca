# First look at start time and memory of the two real servers; not a pass/fail measurement.
import json, os, re, shutil, signal, statistics, subprocess, sys, tempfile, time
NODE_SLOT, BUN_SLOT, OUT = map(os.path.abspath, sys.argv[1:4]); ROUNDS = int(sys.argv[4]); IDLE_MIN = int(sys.argv[5])
import glob
node = glob.glob(os.path.join(os.path.dirname(NODE_SLOT), 'runtimes', 'node-*', 'bin', 'node'))[0]
CMD = {'node': [node, '--disable-wasm-trap-handler', '--wasm-max-mem-pages=1024', '--max-semi-space-size=8', NODE_SLOT + '/' + os.environ['NODE_ENTRY']], 'bun': [BUN_SLOT + '/orcad']}
port = [41000]
def start(kind):
    home = tempfile.mkdtemp(prefix='srv-'); port[0] += 1
    env = {'HOME': home, 'PATH': '/usr/bin:/bin:/usr/sbin:/sbin', 'SHELL': '/bin/zsh', 'TMPDIR': os.environ.get('TMPDIR', '/tmp'), 'ORCA_USER_DATA': home + '/ud', 'ORCA_VERSION': 'lab', 'ORCA_TELEMETRY_DISABLED': '1', 'DO_NOT_TRACK': '1', 'ORCA_BACKGROUND_LAUNCH': '1', 'LANG': 'en_US.UTF-8'}
    ready, log = open(home + '/ready', 'w'), open(home + '/log', 'w')
    t = time.time(); p = subprocess.Popen(CMD[kind] + ['--json', '--bind', '127.0.0.1', '--port', str(port[0])], env=env, cwd=home, stdout=ready, stderr=log, start_new_session=True)
    while 'orca_server_ready' not in open(home + '/ready').read():
        if p.poll() is not None or time.time() - t > 90:
            print(kind, 'FAILED', p.poll(), open(home + '/log').read()[-1500:], flush=True); stop((p, home, 0)); return None
        time.sleep(0.01)
    return p, home, round((time.time() - t) * 1000)
def tree(pid):
    rows = [l.split(None, 2) for l in subprocess.run(['ps', '-axo', 'pid=,ppid=,comm='], capture_output=True, text=True).stdout.splitlines()]
    found, todo = [], [str(pid)]
    while todo:
        c = todo.pop(); found += [(r[0], r[2]) for r in rows if r[0] == c]; todo += [r[0] for r in rows if r[1] == c]
    return found
def footprint(pid):
    o = subprocess.run(['sudo', 'footprint', '-p', str(pid), '-f', 'bytes'], capture_output=True, text=True).stdout
    m = re.search(r'phys_footprint:\s+(\d+)', o) or re.search(r'Footprint:\s+(\d+) B', o)
    return round(int(m.group(1)) / 1e6, 1) if m else None
def sample(s):
    procs = tree(s[0].pid); rss = subprocess.run(['ps', '-o', 'rss=', '-p', str(s[0].pid)], capture_output=True, text=True).stdout.strip()
    each = [(os.path.basename(n), footprint(p)) for p, n in procs]
    return {'server_mb': each[0][1], 'tree_mb': round(sum(v or 0 for _, v in each), 1), 'rss_mb': round(int(rss or 0) / 1024, 1), 'procs': [n for n, _ in each]}
def stop(s):
    try: os.killpg(s[0].pid, signal.SIGTERM)
    except ProcessLookupError: pass
    try: s[0].wait(15)
    except subprocess.TimeoutExpired: os.killpg(s[0].pid, signal.SIGKILL)
    shutil.rmtree(s[1], ignore_errors=True)
rows = []
for r in range(ROUNDS + 1):
    for kind in (['node', 'bun'] if r % 2 else ['bun', 'node']):
        s = start(kind)
        if not s: continue
        time.sleep(20); row = {'round': r, 'kind': kind, 'start_ms': s[2], **sample(s)}; stop(s)
        print(json.dumps(row), flush=True); rows.append(row)
pairs = [(k, start(k)) for k in ['node', 'bun', 'node', 'bun']]
idle = []
for m in range(0, IDLE_MIN + 1, 2):
    if m: time.sleep(120)
    for i, (k, s) in enumerate(pairs):
        if s: row = {'minute': m, 'kind': k, 'n': i, **sample(s)}; print(json.dumps(row), flush=True); idle.append(row)
for _, s in pairs:
    if s: stop(s)
json.dump({'rounds': rows, 'idle': idle}, open(OUT, 'w'))
for k in ['node', 'bun']:
    x = [r for r in rows if r['kind'] == k and r['round']]
    if x: print('SUMMARY', k, 'n', len(x), 'first start', [r['start_ms'] for r in rows if r['kind'] == k and not r['round']], 'start p50', statistics.median(r['start_ms'] for r in x), 'min/max', min(r['start_ms'] for r in x), max(r['start_ms'] for r in x), 'server MB', statistics.median(r['server_mb'] or 0 for r in x), 'tree MB', statistics.median(r['tree_mb'] for r in x))
