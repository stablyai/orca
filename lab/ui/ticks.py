# CPU ticks (own and children's) of a process and its descendants over N seconds, and how often a thread was running or waiting for the disk
import glob, json, os, sys, time
root, secs = int(sys.argv[1]), int(sys.argv[2])
def stat(p):
    s = open(p + '/stat').read(); return s[s.rindex(')') + 2:].split()
def family():
    a = {}
    for d in glob.glob('/proc/[0-9]*'):
        try: a[int(d[6:])] = stat(d)
        except OSError: pass
    ids = {root}; n = 0
    while n != len(ids): n = len(ids); ids |= {p for p, s in a.items() if int(s[1]) in ids}
    return {(p, a[p][19]): sum(map(int, a[p][11:15])) for p in ids if p in a}
def busy(ps):
    for p, _ in ps:
        for t in glob.glob(f'/proc/{p}/task/*'):
            try:
                if stat(t)[0] in 'DR': return True
            except OSError: pass
    return False
used, last, b, looks = 0, family(), 0, 0
for _ in range(secs // 5):
    time.sleep(5); now = family(); used += sum(max(0, v - last.get(k, 0)) for k, v in now.items()); last = now; looks += 1; b += busy(now)
print(json.dumps(dict(ticks=used, seconds=secs, looksBusy=b, looks=looks, alive=os.path.exists(f'/proc/{root}'))))
