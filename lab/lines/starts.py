# LAB ONLY. starts.py <rounds> <out.jsonl>   does a bench program ever hang while it starts, and in which build? Linux only.
# Starts the programs exactly as run.py does: base, same and fix in random order, the earlier ones still open.
import json, os, random, shutil, socket, subprocess, sys, tempfile, time

rounds, out = int(sys.argv[1]), sys.argv[2]
sys.argv = ['run.py', '1', '0', '-', 'base,same,fix']
import run

ARMS = ['base', 'same', 'fix']
LOGS = os.path.join(run.HERE, 'hangs')
os.makedirs(LOGS, exist_ok=True)


def put(**x):
    with open(out, 'a') as f:
        f.write(json.dumps(x) + '\n')


def family(pid):
    """The program with everything it started, and what each process waits for."""
    text = subprocess.run(['ps', '-eLo', 'pid,ppid,lwp,stat,wchan:32,etimes,time,args'], capture_output=True, text=True).stdout.splitlines()
    pids, grew = {pid}, True
    while grew:
        more = {int(l.split()[0]) for l in text[1:] if int(l.split()[1]) in pids} - pids
        pids |= more
        grew = bool(more)
    return '\n'.join([text[0]] + [l[:400] for l in text[1:] if int(l.split()[0]) in pids])


for r in range(rounds):
    for runtime in run.RUNTIMES:
        P, S = [], []
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as d:
            for arm in random.sample(ARMS, 3):
                with socket.create_server(('127.0.0.1', 0)) as server:
                    folder = os.path.join(d, arm)
                    os.mkdir(folder)
                    cmd, env = run.command(runtime, arm, 'cpu', 'seq', folder)
                    env['BENCH_PORT'] = str(server.getsockname()[1])
                    log = os.path.join(d, f'{arm}.log')
                    with open(log, 'wb') as f:
                        at = time.monotonic()
                        p = subprocess.Popen(cmd, env=env, stdout=f, stderr=f)
                    P.append(p)
                    state, code = 'ok', None
                    server.settimeout(1)
                    while True:
                        try:
                            S.append(server.accept()[0])
                            break
                        except TimeoutError:
                            waited, code = time.monotonic() - at, p.poll()
                            if code is not None:
                                state = 'ended'
                                break
                            if waited > 120 and state == 'ok':
                                state = 'hang'
                                name = f"{os.environ.get('JOB_N', '0')}-{r}-{runtime}-{arm}"
                                with open(os.path.join(LOGS, f'{name}.txt'), 'w') as f:
                                    f.write(family(p.pid))
                            if waited > 240:
                                break
                    put(r=r, runtime=runtime, arm=arm, state=state, code=code, late=state == 'hang' and p.poll() is None and time.monotonic() - at < 240, s=round(time.monotonic() - at, 3))
                    if state != 'ok':
                        shutil.copy(log, os.path.join(LOGS, f"{os.environ.get('JOB_N', '0')}-{r}-{runtime}-{arm}.log"))
            for s in S:
                s.close()
            for p in P:
                try:
                    p.wait(20)
                except subprocess.TimeoutExpired:
                    put(r=r, runtime=runtime, arm='-', state='slow to end', s=20)
                    p.kill()
                    p.wait()
put(done=rounds)
