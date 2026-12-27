# LAB ONLY. run.py <rounds> <memory rounds> <out.json> <arms>   processor time and memory of xterm's lines, see RULE.md
import json, os, random, subprocess, sys, tempfile

rounds, memory, path, arms = int(sys.argv[1]), int(sys.argv[2]), sys.argv[3], sys.argv[4].split(',')
HERE = os.path.dirname(os.path.abspath(__file__))
WIN, LINUX = sys.platform == 'win32', sys.platform == 'linux'
ELECTRON = os.path.join(HERE, 'electron', {'win32': 'electron.exe', 'linux': 'electron'}.get(sys.platform, 'Electron.app/Contents/MacOS/Electron'))
KIND = {'base': 'base', 'same': 'base', 'fix': 'fix'}


def one(runtime, arm, mode, kind):
    b, env = KIND[arm], dict(os.environ, ORCA_BACKGROUND_LAUNCH='1')
    env.pop('ORCA_XTERM_FAST_PATH', None)
    if runtime == 'page':
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as d:
            out = os.path.join(d, 'out.json')
            env.update(BENCH=f'{mode} {kind}', BENCH_OUT=out)
            cmd = [ELECTRON, f'--user-data-dir={d}'] + (['--ozone-platform=headless', '--no-sandbox'] if LINUX else [])
            p = subprocess.run(cmd + [os.path.join(HERE, 'electron-main.cjs'), os.path.join(HERE, f'page-{b}.js')], env=env, capture_output=True, text=True, timeout=300)
            if not os.path.exists(out):
                raise SystemExit(f'page {arm}: exit {p.returncode} {p.stderr[-600:]}')
            x = json.load(open(out))
    else:
        if runtime == 'bun':
            cmd = [os.path.join(HERE, f'aot-{b}' + ('.exe' if WIN else ''))]
        else:
            cmd = ['node', '--expose-gc', os.path.join(HERE, f'node-{b}.cjs')]
            env['ORCA_XTERM_FAST_PATH'] = '1' if runtime == 'nodeFast' else '0'
        pin = ['taskset', '-c', '1'] if LINUX and mode == 'cpu' else []
        p = subprocess.run(pin + cmd + [mode, kind], env=env, capture_output=True, text=True, timeout=300)
        if p.returncode:
            raise SystemExit(f'{runtime} {arm}: exit {p.returncode} {p.stderr[-600:]}')
        x = json.loads(p.stdout)
    assert x.get('ok') or x.get('count') == (100 if runtime == 'page' else 200) // (4 if kind == 'marks' else 1), (runtime, arm, x)
    return x


out = []
for mode, n, kinds in (('cpu', rounds, ['seq']), ('mem', memory, ['seq', 'logs', 'marks'])):
    for r in range(n):
        for runtime in ('node', 'nodeFast', 'bun', 'page'):
            for kind in kinds:
                for arm in random.sample(arms, len(arms)):
                    out.append(dict(r=r, runtime=runtime, mode=mode, kind=kind, arm=arm, **one(runtime, arm, mode, kind)))
json.dump(out, open(path, 'w'))
