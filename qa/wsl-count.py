# as root in the distro: kinds and counts of processes, never a command line. A childless /init relay counts only if it is there in two samples 5 s apart
import json, os, re, sys, time
def read(p):
    try: return open(p, 'rb').read()
    except OSError: return b''
def sample():
    up = float(read('/proc/uptime').split()[0]); hz = os.sysconf('SC_CLK_TCK'); o = {}
    for d in os.listdir('/proc'):
        if not d.isdigit(): continue
        st = read(f'/proc/{d}/stat').decode(errors='replace')
        if not st: continue
        comm = st[st.index('(') + 1:st.rindex(')')]; f = st[st.rindex(')') + 2:].split()
        o[int(d)] = dict(comm=comm, ppid=int(f[1]), state=f[0], start=int(f[19]), age=up - int(f[19]) / hz, args=read(f'/proc/{d}/cmdline').replace(b'\0', b' ').decode(errors='replace').strip())
    me = os.getpid(); own = set()
    while me in o and me > 1: own.add(me); me = o[me]['ppid']
    return {p: x for p, x in o.items() if p not in own}
KINDS = [('holder shell', r'orca-wsl-distro-holder|wsl-holder-release'), ('terminal daemon', r'orca-terminal-host'), ('orcad worker', r'worker-thread-chil'), ('folder watcher', r'parcel-watcher'), ('hook relay', r'wsl-agent-hook-relay'), ('command loop', r'orca-wsl-exec-loop'), ('agent keeper', r'orca-provider-exec'), ('terminal shell', r'shell-ready'), ('bridge', r'orca_node_bridge|stdio-bridge|set \+o posix; relay_cat'), ('qa hold', r'sleep infinity'), ('hung git', r'^sleep 181'), ('hung command', r'sleep 9999'), ('orcad', r'\.orca[^ ]*/orcad-|orcad[^ ]*\.js')]
def kind(x):
    a = x['args']
    if a.startswith('/init') or (not a and re.match(r'Relay|SessionLeader|init|plan9', x['comm'])): return '/init ' + re.sub(r'[\d()]+', '', x['comm'])
    for n, r in KINDS:
        if re.search(r, a): return n
    return None
def childless(s):
    par = {x['ppid'] for x in s.values()}
    return {(p, x['start']): x for p, x in s.items() if p > 2 and p not in par and x['args'].startswith('/init') and not re.match(r'plan9|init', x['comm'])}
a = sample(); ca = childless(a); time.sleep(5); b = sample(); cb = childless(b); both = [cb[k] for k in cb if k in ca]
n = {}; other = {}
for x in b.values():
    if not x['args'] and not kind(x): continue
    k = kind(x); t = n if k else other; k = k or x['comm']; t[k] = t.get(k, 0) + 1
v = sorted(set(re.findall(r'orcad-(\d[\w.]*)\+', ' '.join(x['args'] for x in b.values()))))
print(json.dumps(dict(kinds=n, other=other, childless=len(both), childlessOver60s=sum(x['age'] > 60 for x in both), ages=sorted(round(x['age']) for x in both)[-12:], init=sum(x['args'].startswith('/init') for x in b.values()), zombies=sum(x['state'] == 'Z' for x in b.values()), orcadVersions=v)))
