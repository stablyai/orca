"""Hits Bun server processes on the host (root).
strike.py now  <pid> <busy|idle>    makes this server hang: its main thread runs an endless loop from here on
strike.py next <kill|idle> <max>    waits for new servers and kills or hangs each one at its very start, until /tmp/strike.stop exists
"""
import os, platform, signal, sys, time

ARM = platform.machine() == 'aarch64'
le = lambda *w: b''.join(x.to_bytes(4, 'little') for x in w)
# busy: a jump to itself. idle: a wait without end, called again and again, so it uses no CPU.
CODE = {
    'busy': le(0x14000000) if ARM else b'\xeb\xfe',
    'idle': le(0xD2800000, 0xD2800001, 0xD2800002, 0xD2800003, 0xD2800928, 0xD4000001, 0x17FFFFFA)
    if ARM
    else b'\xb8\x22\x00\x00\x00\x0f\x05\xeb\xf7',
}


def state(pid):
    return open('/proc/%d/stat' % pid).read().rsplit(')', 1)[1].split()[0]


def hang(pid, how):
    os.kill(pid, signal.SIGSTOP)
    try:
        end = time.time() + 5
        while state(pid) != 'T':
            if time.time() > end:
                raise RuntimeError('did not stop')
        pc = int(open('/proc/%d/syscall' % pid).read().split()[-1], 16)
        with open('/proc/%d/mem' % pid, 'r+b', buffering=0) as m:
            m.seek(pc)
            m.write(CODE[how])
            m.seek(pc)
            assert m.read(len(CODE[how])) == CODE[how]
    finally:
        os.kill(pid, signal.SIGCONT)
    return hex(pc)


def servers():
    out = set()
    for d in os.listdir('/proc'):
        if d.isdigit():
            try:
                if os.readlink('/proc/%s/exe' % d).replace(' (deleted)', '').endswith('/orcad') and b'--bind' in open(
                    '/proc/%s/cmdline' % d, 'rb'
                ).read().split(b'\0'):
                    out.add(int(d))
            except OSError:
                pass
    return out


def log(*a):
    with open('/tmp/strike.log', 'a') as f:
        print('%.3f' % time.time(), *a, file=f, flush=True)


if sys.argv[1] == 'now':
    print(hang(int(sys.argv[2]), sys.argv[3]))
else:
    how, left = sys.argv[2], int(sys.argv[3])
    known = servers()
    log('ready', how, sorted(known))
    while left and not os.path.exists('/tmp/strike.stop'):
        for pid in servers() - known:
            known.add(pid)
            try:
                log(how, pid, os.kill(pid, signal.SIGKILL) if how == 'kill' else hang(pid, how))
                left -= 1
            except (OSError, RuntimeError) as e:
                log('missed', pid, repr(e))
        time.sleep(0.002)
    log('end')
