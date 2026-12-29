# LAB ONLY. run.py <platform of rounds.json | number of rounds> <memory rounds> <out.json> <arms>   see RULE.md
import json, os, random, socket, subprocess, sys, tempfile

memory_rounds, path, arms = int(sys.argv[2]), sys.argv[3], sys.argv[4].split(',')
HERE = os.path.dirname(os.path.abspath(__file__))
WIN, LINUX = sys.platform == 'win32', sys.platform == 'linux'
ELECTRON = os.path.join(HERE, 'electron', {'win32': 'electron.exe', 'linux': 'electron'}.get(sys.platform, 'Electron.app/Contents/MacOS/Electron'))
RUNTIMES = ('node', 'nodeFast', 'bun', 'page')
ROUNDS = dict.fromkeys(RUNTIMES, int(sys.argv[1])) if sys.argv[1].isdigit() else json.load(open(os.path.join(HERE, 'rounds.json')))[sys.argv[1]]
KIND = {'same': 'base', 'baseLess': 'base', 'fixMore': 'fix'}
EXTRA = {'baseLess': {'OPENS': '50'}, 'fixMore': {'BALLAST': '14'}}


# Second stage only: the rows to measure, by runtime.
ONLY = json.loads(os.environ.get('ONLY') or 'null')
if ONLY:
    ROUNDS = {k: v for k, v in ROUNDS.items() if k in ONLY}
WARM, PASSES = 0, int(os.environ.get('PASSES', '14'))
# Traced run only: ONLY='{"page":""}' runs every desktop row and keeps each collection.
TRACE, COLLECTIONS = os.environ.get('TRACE') == '1', []
LOGS = os.path.join(HERE, 'logs')
os.makedirs(LOGS, exist_ok=True)


def command(runtime, arm, mode, kind, folder):
    b, env = KIND.get(arm, arm), dict(os.environ, ORCA_BACKGROUND_LAUNCH='1')
    env.pop('ORCA_XTERM_FAST_PATH', None)
    pin = ['taskset', '-c', '1'] if LINUX and mode == 'cpu' else []
    if runtime == 'page':
        env.update(BENCH=f'{mode} {kind}', BENCH_OUT=os.path.join(folder, 'out.json'))
        flags = ['--ozone-platform=headless', '--no-sandbox'] if LINUX else []
        return pin + [ELECTRON, f'--user-data-dir={folder}'] + flags + [os.path.join(HERE, 'electron-main.cjs'), os.path.join(HERE, f'page-{b}.js')], env
    if runtime == 'bun':
        return pin + [os.path.join(HERE, f'aot-{b}' + ('.exe' if WIN else '')), mode, kind], env
    env['ORCA_XTERM_FAST_PATH'] = '1' if runtime == 'nodeFast' else '0'
    return pin + ['node', *(['--min-semi-space-size=96', '--max-semi-space-size=96', '--max-old-space-size=6144'] if os.environ.get('CLEAN') else []), '--expose-gc', os.path.join(HERE, f'node-{b}.cjs'), mode, kind], env


def memory(runtime, arm, kind):
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as d:
        cmd, env = command(runtime, arm, 'mem', kind, d)
        p = subprocess.run(cmd, env=env, capture_output=True, text=True, timeout=300)
        out = os.path.join(d, 'out.json')
        if p.returncode or runtime == 'page' and not os.path.exists(out):
            raise SystemExit(f'{runtime} {arm}: exit {p.returncode} {p.stderr[-600:]}')
        x = json.load(open(out)) if runtime == 'page' else json.loads(p.stdout)
    assert x.get('count') == (100 if runtime == 'page' else 200) // (4 if kind in ('marks', 'linkrow', 'accents') else 1), (runtime, arm, x)
    return x


def turns(runtime, arms):
    """One process per build, all alive; one pass over all kinds of work at a time, in a new random order each time."""
    P, S = {}, {}
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as d:
        try:
            for arm in random.sample(arms, len(arms)):
                with socket.create_server(('127.0.0.1', 0)) as server:
                    server.settimeout(120)
                    folder = os.path.join(d, arm)
                    os.mkdir(folder)
                    cmd, env = command(runtime, arm, 'cpu', 'all', folder)
                    env.update(EXTRA.get(arm, {}))
                    env.update({'TRACE_OUT': os.path.join(folder, 'trace.json')} if TRACE else {})
                    env['BENCH_PORT'] = str(server.getsockname()[1])
                    # Outside the temporary folder, so a failed job still has it.
                    log = open(os.path.join(LOGS, f'{runtime}-{arm}.log'), 'wb')
                    P[arm] = subprocess.Popen(cmd, env=env, stdout=log, stderr=log)
                    log.close()
                    S[arm] = server.accept()[0]
                    S[arm].settimeout(120)
            got, hashes = {arm: [] for arm in arms}, set()
            for i in range(WARM + PASSES):
                for arm in random.sample(arms, len(arms)):
                    S[arm].sendall(b'h' if i % 6 == 5 else b'x')
                    line = b''
                    while not line.endswith(b'\n'):
                        part = S[arm].recv(4096)
                        assert part, (runtime, arm, 'ended early')
                        line += part
                    x = json.loads(line)
                    hashes.add((i, x['hash']))
                    if i >= WARM:
                        got[arm].append({k: [round(q, 3) if isinstance(q, (int, float)) else q for q in v] for k, v in x['out'].items()})
                assert len({h for j, h in hashes if j == i}) == 1, (runtime, i, 'the builds show different text', hashes)
            return got
        finally:
            for s in S.values():
                s.close()
            for p in P.values():
                try:
                    p.wait(20)
                except subprocess.TimeoutExpired:
                    p.kill()
                    p.wait()
            if TRACE:
                COLLECTIONS.append({arm: json.load(open(os.path.join(d, arm, 'trace.json'))) for arm in P})


if __name__ == '__main__':
    out = []
    end = __import__('time').time() + 60 * float(os.environ['MINUTES'])
    r = 0
    while __import__('time').time() < end:
        for arm, passes in turns(os.environ.get('RT', 'node'), arms).items():
            out.append(dict(r=r, arm=arm, passes=passes))
        r += 1
        json.dump(out, open(path, 'w'))
    print(path, 'rounds', r)
