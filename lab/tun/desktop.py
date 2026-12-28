# LAB ONLY. desktop.py <folder with copies of built files> <electron> <node>   what loading each file leaves in memory, by compile cache and malloc setting
import json, os, platform, shutil, statistics as st, subprocess, sys, tempfile

folder, electron, node = map(os.path.abspath, sys.argv[1:4])
REPEATS = int(os.environ.get("REPEATS", 3))
HERE = os.path.dirname(os.path.abspath(__file__))
LINUX = sys.platform == 'linux'
print(platform.platform(), platform.machine(), platform.processor())
if LINUX:
    print([l for l in open('/proc/cpuinfo') if 'model name' in l or 'CPU part' in l][:1])
SETTING = {'GLIBC_TUNABLES': 'glibc.malloc.mmap_threshold=16384'}
for name in sorted(os.listdir(folder), key=lambda f: -os.path.getsize(os.path.join(folder, f))):
    size = os.path.getsize(os.path.join(folder, name)) / 1e6
    print(f'== {name} {size:.1f} MB')
    for how in ('Node', 'Electron as Node', 'Electron main'):
        for tun in ((False, True) if LINUX else (False,)):
            got = {'off': [], 'first': [], 'later': []}
            for _ in range(REPEATS):
                with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as d:
                    for state in got:
                        env = dict(os.environ, FILE=os.path.join(folder, name), OUT=os.path.join(d, 'out.json'), CACHE='' if state == 'off' else os.path.join(d, 'cache'))
                        env.pop('ELECTRON_RUN_AS_NODE', None)
                        if tun:
                            env.update(SETTING)
                        script = os.path.join(HERE, 'compile.cjs')
                        if how == 'Electron as Node':
                            env['ELECTRON_RUN_AS_NODE'] = '1'
                        flags = [f'--user-data-dir={d}/u'] + (['--ozone-platform=headless', '--no-sandbox'] if LINUX else []) if how == 'Electron main' else []
                        p = subprocess.run([node if how == 'Node' else electron, *flags, script], env=env, capture_output=True, text=True, timeout=120)
                        if not os.path.exists(env['OUT']):
                            raise SystemExit(f'{how} {state}: {p.returncode} {p.stderr[-500:]}')
                        got[state].append(json.load(open(env['OUT'])))
                        os.remove(env['OUT'])
            print(f"  {how:17}{'with setting' if tun else 'as is':13}", '   '.join(f"{s}: keeps {st.median(x['kept'] for x in g):6.1f} MB in {st.median(x['ms'] for x in g):5.0f} ms" for s, g in got.items()), got['later'][0]['tag'])
