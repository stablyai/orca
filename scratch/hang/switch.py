"""Two desktops on one host, one with the built-in ssh and one with the system's: switch.py <order+order> <rounds> <first>.
steps.py says what each step does and which server must run after it. judge_switch.py reads the raw files."""
import threading, traceback
from retry import *
from steps import STEPS

SWITCH = os.path.join(os.path.dirname(DRIVER), 'switch.cjs')
VERSIONS = {'1': os.environ['PROBE_V1'], '2': os.environ['PROBE_V2']}

class Switch(Retry):
    def prepare(self):
        self.install()
        sh(f'rm -rf "{self.slot}"; install -d -o {self.user} {self.home}/fake')
        with open(f'{self.home}/fake/nohup', 'w') as f:
            f.write('#!/bin/sh\necho "$(echo "$*" | grep -o "orcad-[0-9.]*+[0-9a-f]*" | head -n 1) $$ $(date +%s.%N)" >> ~/fake/launches.log\nexec /usr/bin/nohup "$@"\n')
        with open(f'{self.home}/.bashrc', 'w') as f:
            f.write(f'{QUIET}export PATH={self.home}/fake:$PATH\n')
        sh(f'chmod 755 {self.home}/fake/nohup; chown {self.user}: {self.home}/.bashrc')
        self.note('node-only', **self.drive('node-only', PROBE_APP_VERSION=VERSIONS['1']))
        wake = self.drive('wake', '1')['wakes'][0]
        self.note('first', outcome=wake['outcome'], error=wake.get('error'))
        slot = f'{self.home}/.orca-remote/orcad-{NODE}'
        self.pairing = f'/tmp/pairing-{self.user}'
        with open(self.pairing, 'w') as f:
            f.write(next(json.loads(l)['pairing']['url'] for l in read(f'{slot}/.orcad-readiness').splitlines() if 'orca_server_ready' in l))
        self.local = {'B': 24000 + next(NEXT) + 700, 'S': 24000 + next(NEXT) + 700}

    def step(self, n, who, action, wanted):
        desk, version = who
        home = f'/tmp/switch-{self.user}-{desk}'
        os.makedirs(home, exist_ok=True)
        env = {'PATH': os.environ['PATH'], 'HOME': home, 'PROBE_KEY': KEY, 'ORCA_BACKGROUND_LAUNCH': '1', 'DO_NOT_TRACK': '1', 'ORCA_TELEMETRY_DISABLED': '1',
               'PROBE_SSH_PORT': os.environ.get('PROBE_SSH_PORT', '22'), 'PROBE_ENV': f'11111111-2222-4333-8444-{self.local[desk]:012d}', 'PROBE_APP_VERSION': VERSIONS[version],
               'ORCA_ORCAD_TEMPLATE_PATH': f'/rel/template{version}', 'ORCA_BUN_LINUX_SERVER_URL': f'http://127.0.0.1:8099/bun{version}.tar.zst', 'ORCA_BUN_LINUX_SERVER_ARM64_URL': f'http://127.0.0.1:8099/bun{version}.tar.zst',
               **({'ORCA_SSH_FORCE_SYSTEM_TRANSPORT': '1'} if desk == 'S' else {'PROBE_WAIT_INSTALL': '1'} if wanted.startswith('node') else {})}
        before, at = len(self.starts()), time.time()
        try:
            done = subprocess.run([NODE_BIN, SWITCH, action, self.user, self.pairing, str(self.port), str(self.local[desk]), f'{home}/data'], capture_output=True, text=True, env=env, timeout=600)
            lines, code, err = done.stdout.splitlines(), done.returncode, done.stderr[-600:]
        except subprocess.TimeoutExpired as late:
            lines, code, err = (late.stdout or b'').decode().splitlines(), 'timeout', ''
        with open(f'{self.dir}/step-{n:02d}-{who}-{action}.jsonl', 'w') as f:
            f.write('\n'.join(lines) + '\n')
        record = json.loads(read(f'{self.home}/.orca-remote/orcad-active.json'))
        starts = self.starts()
        self.note('step', n=n, who=who, action=action, wanted=wanted, active=record.get('active'), app=record.get('activeAppVersion'), new_starts=starts[before:], running=[s for s in starts if s[3]],
                  took=round(time.time() - at, 1), code=code, err=err)

    def starts(self):
        try: rows = [l.split() for l in read(self.launches).splitlines()]
        except OSError: rows = []
        return [(what, int(pid), float(at), alive_since(int(pid), float(at))) for what, pid, at in rows]

def run_order(order, n):
    case = Switch(f'switch_{order}', n)
    def body():
        case.prepare()
        names = {k: open(f'/rel/{k}.version').read().strip() for k in ('bun1', 'node1', 'bun2', 'node2')}
        case.note('versions', **names)
        for i, (who, action, wanted) in enumerate(STEPS[order], 1):
            case.step(i, who, action, wanted)
    guarded(case, body)

if __name__ == '__main__':
    for n in range(int(sys.argv[3]), int(sys.argv[3]) + int(sys.argv[2])):
        threads = []
        for order in sys.argv[1].split('+'):
            threads.append(threading.Thread(target=run_order, args=(order, n)))
            threads[-1].start()
            time.sleep(8)
        for t in threads:
            t.join()
