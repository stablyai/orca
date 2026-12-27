# SCRATCH: python3 -I fresh-files.py <lab dir>. Is the high private number after unpacking the server's own memory, or its unwritten program files?
import collections, json, os, re, signal, subprocess, sys, time
lab = sys.argv[1]
KEYS = ['Rss', 'Private_Dirty', 'Private_Clean', 'Shared_Dirty', 'Shared_Clean', 'Anonymous']


def look(pid, when):
    c, name = collections.Counter(), ''
    for line in open(f'/proc/{pid}/smaps'):
        m = re.match(r'^[0-9a-f]+-[0-9a-f]+ \S+ \S+ \S+ \d+ *(.*)$', line)
        if m:
            name = m[1]
            continue
        k = line.split()
        if k[0][:-1] in KEYS:
            c[k[0][:-1]] += int(k[1])
            if name.startswith('/'):
                c['files ' + k[0][:-1]] += int(k[1])
                if k[0] == 'Private_Dirty:':
                    c[name] += int(k[1])
    dirty = re.search(r'Dirty:\s+(\d+)', open('/proc/meminfo').read())[1]
    top = [(n.split('/')[-1], v // 1000) for n, v in c.most_common() if n.startswith('/')][:3]
    print(f'{when:44}', ' '.join(f'{k} {c[k] / 1000:.1f}' for k in KEYS), f"| in files: dirty {c['files Private_Dirty'] / 1000:.1f}, of it anonymous {c['files Anonymous'] / 1000:.1f}", top, f'| machine Dirty {int(dirty) / 1000:.0f}', flush=True)


def server(slot, home):
    os.makedirs(home + '/u', exist_ok=True)
    d = f'{lab}/slots/{slot}'
    pair = json.load(open(d + '/orcad-runtime-fallback.json'))['pairs'][0]
    env = dict(HOME=home, USER='bench', SHELL='/bin/bash', PATH='/usr/bin:/bin', LANG='C.UTF-8', ORCA_USER_DATA=home + '/u', ORCA_BACKGROUND_LAUNCH='1', ORCA_TELEMETRY_DISABLED='1', DO_NOT_TRACK='1', ORCA_ORCAD_MANAGED_ACTIVATION_ROOT=home + '/act')
    p = subprocess.Popen([f"{d}/orcad-{pair['bun']}/orcad", '--json', '--port', '0'], env=env, cwd=home, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)
    for line in p.stdout:
        if 'orca_server_ready' in line:
            return p


def stop(p):
    p.send_signal(signal.SIGTERM)
    p.wait(30)
    time.sleep(1)


for slot in ('bun', 'bunkw'):
    p = server(slot, f'/tmp/fresh-{slot}')
    look(p.pid, f'{slot}: started right after unpacking')
    time.sleep(10)
    look(p.pid, f'{slot}: 10 s later, nothing done')
    os.sync()
    look(p.pid, f'{slot}: after sync, same process')
    stop(p)
    p = server(slot, f'/tmp/fresh-{slot}')
    look(p.pid, f'{slot}: started again')
    stop(p)
