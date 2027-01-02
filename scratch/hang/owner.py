"""Who owns the profile: a real server's lock, living, paused, damaged and dead with its number reused. owner.py <bun+node> <rounds> <first>.
Every question goes to both copies of the check, over SSH. judge_owner.py reads the raw files."""
from retry import *

GONE = object()
class Owner(Retry):
    def ask(self, name, want, **more):
        said = self.drive('owner')
        self.note('asked', name=name, want=want, bun=said.get('bun'), node=said.get('node'), error=said.get('error'), lock_age=round(time.time() - os.stat(self.lock).st_mtime, 1), **more)

    def ask_shifted(self, name):
        """The same question from another time namespace, whose clock since boot is 12 days ahead."""
        commands, said = self.drive('owner')['commands'], {}
        for kind, line in commands.items():
            done = subprocess.run(['unshare', '--time', '--boottime', '1000000', '--fork', 'runuser', '-u', self.user, '--', 'sh', '-c', line], capture_output=True, text=True)
            said[kind] = done.stdout.strip() or 'ERROR ' + done.stderr[-300:]
        ticks = subprocess.run(['unshare', '--time', '--boottime', '1000000', '--fork', 'cat', f'/proc/{self.pid}/stat'], capture_output=True, text=True).stdout.rpartition(') ')[2].split()
        self.note('asked', name=name, want='LIVE', **said, shifted=bool(ticks) and int(ticks[19]) != started(self.pid), lock_age=round(time.time() - os.stat(self.lock).st_mtime, 1))

    def put(self, age=None, **change):
        """The lock with some fields changed; its file time stays, or is set `age` seconds back."""
        at = os.stat(self.lock).st_mtime if age is None else time.time() - age
        record = {k: v for k, v in {**self.record, **change}.items() if v is not GONE}
        with open(self.lock, 'w') as f:
            f.write(json.dumps(record))
        os.utime(self.lock, (at, at))

    def damaged(self, when):
        for field in ('linuxStartTicks', 'startedAtMs', 'linuxPidNs', 'bootId', 'machineIdentity', 'acquiredAt'):
            for label, value in (('missing', GONE), ('null', None), ('odd', 7)):
                self.put(**{field: value})
                self.ask(f'{when}, {field} {label}', 'KEPT')
        self.put()

def case(kind, n):
    c = Owner(f'owner_{kind}', n)
    def body():
        c.prepare()
        if kind == 'node':
            c.slot = f'{c.home}/.orca-remote/orcad-{NODE}'
            c.note('node-only', **c.drive('node-only'))
        c.first_server(terminals=False)
        c.ticks, c.lock = started(c.pid), f'{c.data}/orcad.lock'
        c.record = json.loads(read(c.lock))
        c.note('lock', record=c.record, runtime_file=os.path.exists(f'{c.data}/orca-runtime.json'), ticks=c.ticks, version=c.record['version'])
        other = str(int(c.record['linuxStartTicks']) - 3000)
        wrong = {'linuxStartTicks': other, 'startedAtMs': c.record['startedAtMs'] - 30000}
        c.ask('alive', 'LIVE')
        c.put(age=0, **wrong); c.ask('alive, wrong start time, fresh lock', 'LIVE')
        c.put(age=0)
        os.kill(c.pid, signal.SIGSTOP)
        time.sleep(330)
        c.ask('paused past the window', 'LIVE', state=read(f'/proc/{c.pid}/stat').rpartition(') ')[2][0])
        c.ask_shifted('paused past the window, asked from another time namespace')
        c.put(**wrong); c.ask('paused past the window, wrong start time', 'LIVE')
        c.damaged('paused past the window')
        os.kill(c.pid, signal.SIGCONT)
        fresh = wait(lambda: time.time() - os.stat(c.lock).st_mtime < 30, 90)
        c.note('resumed', fresh=fresh, same=started(c.pid) == c.ticks, **c.drive('signin', c.pairing))
        os.kill(c.pid, signal.SIGKILL)
        def take(gap):
            c.other = None
            reuse(c, gap)
            if not c.other: raise RuntimeError('the number was not reused')
        take(0)
        c.ask('dead, number reused at once, fresh lock', 'LIVE')
        c.other[0].kill(); c.other[0].wait()
        take(3.0)
        taken = time.time()
        c.ask('dead, number reused, fresh lock', 'LIVE')
        wait(lambda: time.time() - os.stat(c.lock).st_mtime > 302, 320)
        c.ask('dead, number reused, past the window', 'CLEAR')
        c.ask_shifted('dead, number reused, asked from another time namespace')
        c.damaged('dead, number reused')
        c.ask('dead, number reused, lock whole again', 'CLEAR')
        at = os.stat(c.lock).st_mtime
        os.utime(c.lock, (taken - 1, taken - 1))
        c.ask('dead, number reused 1 s after a refresh', 'LIVE')
        os.utime(c.lock, (at, at))
        wake = c.drive('wake', '1')['wakes'][0]
        time.sleep(3)
        c.note('started-again', outcome=wake['outcome'], error=wake.get('error'), alive=[s[:2] for s in c.servers() if s[3]], other=started(c.other[0].pid) == c.other[1], **c.drive('signin', c.pairing))
        c.other[0].kill()
    guarded(c, body)

if __name__ == '__main__':
    for n in range(int(sys.argv[3]), int(sys.argv[3]) + int(sys.argv[2])):
        threads = [threading.Thread(target=case, args=(kind, n)) for kind in sys.argv[1].split('+')]
        for t in threads: t.start(); time.sleep(20)
        for t in threads: t.join()
