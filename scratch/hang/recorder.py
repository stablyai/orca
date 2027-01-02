"""Raw numbers of one process and its descendants, once a second. Independent of the product's check."""
import json, os, sys, time

def read(path):
    with open(path) as f:
        return f.read()

def stat(path):
    return read(path + '/stat').rpartition(') ')[2].split(' ')

def sample(root):
    table = {}
    for name in os.listdir('/proc'):
        if name.isdigit():
            try:
                table[name] = stat('/proc/' + name)
            except OSError:
                pass
    family, grew = {root}, True
    while grew:
        grew = False
        for pid, now in table.items():
            if pid not in family and now[1] in family:
                family.add(pid)
                grew = True
    out = []
    for pid in sorted(family, key=int):
        if pid not in table:
            continue
        now = table[pid]
        row = {'pid': int(pid), 'start': now[19], 'state': now[0],
               'cpu': sum(int(x) for x in now[11:15])}
        try:
            full = read(f'/proc/{pid}/cmdline').replace('\0', ' ')
            row['role'] = ('server' if pid == root else 'daemon' if 'daemon-entry' in full
                           else 'pty-host' if 'orca-terminal-host' in full else 'other')
            row['cmd'] = full[-90:]
            row['io'] = {k: int(v) for k, v in (l.split(': ') for l in read(f'/proc/{pid}/io').splitlines())}
        except OSError as error:
            row['io_error'] = error.errno
        busy = []
        try:
            for tid in os.listdir(f'/proc/{pid}/task'):
                try:
                    t = stat(f'/proc/{pid}/task/{tid}')
                    if t[0] in 'DR':
                        busy.append([int(tid), t[0], read(f'/proc/{pid}/task/{tid}/comm').strip()])
                except OSError:
                    pass
        except OSError:
            pass
        row['busy'] = busy
        waits = {}
        try:
            for tid in os.listdir(f'/proc/{pid}/task'):
                try:
                    where = read(f'/proc/{pid}/task/{tid}/wchan')
                    if where not in ('0', 'futex_wait_queue', 'futex_do_wait', 'ep_poll', 'do_epoll_wait'):
                        waits[where] = waits.get(where, 0) + 1
                except OSError:
                    pass
        except OSError:
            pass
        row['waits'] = waits
        out.append(row)
    return out

root, seconds, path = sys.argv[1], float(sys.argv[2]), sys.argv[3]
end = time.time() + seconds
seen = None
with open(path, 'a', buffering=1) as f:
    while time.time() < end:
        at = time.time()
        try:
            started = stat('/proc/' + root)[19]
        except OSError:
            f.write(json.dumps({'t': at, 'gone': True}) + '\n')
            break
        if seen not in (None, started):
            f.write(json.dumps({'t': at, 'reused': True}) + '\n')
            break
        seen = started
        rows = sample(root)
        family_now = [r['pid'] for r in rows]
        f.write(json.dumps({'t': at, 'up': float(read('/proc/uptime').split()[0]), 'p': rows}) + '\n')
        # Between the full samples only the thread states, which change too fast for once a second.
        while time.time() - at < 0.85:
            time.sleep(0.15)
            hits = []
            for pid in family_now:
                try:
                    for tid in os.listdir(f'/proc/{pid}/task'):
                        state = stat(f'/proc/{pid}/task/{tid}')[0]
                        if state in 'DR':
                            hits.append([int(pid), int(tid), state])
                except OSError:
                    pass
            if hits:
                f.write(json.dumps({'t': time.time(), 'hits': hits}) + '\n')
        time.sleep(max(0, 1 - (time.time() - at)))
