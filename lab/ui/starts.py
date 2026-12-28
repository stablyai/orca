"""Runs on the made-up host: times the start-up check of two unpacked Bun servers in turns. starts.py <cycles> <even:0|1>"""
import json, os, resource, shutil, subprocess, sys, time, uuid
CYCLES, EVEN = int(sys.argv[1]), int(sys.argv[2])
ROOT = '/home/tester/.orca-remote-lab'
ENV = {'HOME': '/home/tester', 'USER': 'tester', 'LOGNAME': 'tester', 'SHELL': '/bin/bash', 'LANG': 'en_US.UTF-8', 'PATH': '/usr/local/bin:/usr/bin:/bin', 'ORCA_BACKGROUND_LAUNCH': '1'}


def unpack(build):
    d = f'{ROOT}/{build}'
    shutil.rmtree(d, ignore_errors=True)
    os.makedirs(d)
    subprocess.run(['tar', '-xf', f'/var/lab/{build}.tar', '-C', d], check=True)
    top, = os.listdir(d)
    return f'{d}/{top}/orcad'


def check(slot, installer=False):
    nonce, env = str(uuid.uuid4()), {**ENV, **({'ORCAD_RECORD_STARTUP_QUALIFICATION': '1'} if installer else {})}
    before, t = resource.getrusage(resource.RUSAGE_CHILDREN), time.perf_counter()
    try:
        p = subprocess.run([slot + '/orcad', '--orcad-profile-state-preflight', nonce], env=env, cwd='/home/tester', capture_output=True, text=True, timeout=90)
        ms = 1000 * (time.perf_counter() - t)
        a = json.loads(p.stdout)
        good = p.returncode == 0 and a['nonce'] == nonce and a['runtime'] == 'bun' and a['artifactVersion'] == open(slot + '/.version').read().strip()
        why = '' if good else (p.stdout + p.stderr)[-300:]
    except (subprocess.TimeoutExpired, ValueError, KeyError, OSError) as e:
        ms, good, why = 1000 * (time.perf_counter() - t), False, repr(e)[-300:]
    u = resource.getrusage(resource.RUSAGE_CHILDREN)
    return dict(ms=round(ms, 1), ok=good, why=why, cpu=round(1000 * (u.ru_utime + u.ru_stime - before.ru_utime - before.ru_stime)), read=(u.ru_inblock - before.ru_inblock) * 512, faults=u.ru_majflt - before.ru_majflt)


for c in range(CYCLES):
    x, y = ('old', 'new') if (c + EVEN) % 2 == 0 else ('new', 'old')
    slot, first = {}, {}
    for b in (x, y):
        slot[b] = unpack(b)
        first[b] = check(slot[b], True)
    time.sleep(4)
    timed = [dict(build=b, turn=i, **check(slot[b])) for i, b in enumerate((x, y, y, x))]
    print(json.dumps(dict(cycle=c, at=round(time.time(), 1), load=os.getloadavg()[0], installer=first, timed=timed)), flush=True)
