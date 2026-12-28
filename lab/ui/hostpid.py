# host pid of a process of container h1, from its pid inside
import glob, re, subprocess, sys
want = sys.argv[1]; cid = subprocess.run(['docker', 'inspect', '-f', '{{.Id}}', 'h1'], capture_output=True, text=True).stdout.strip()
for f in glob.glob('/proc/[0-9]*/status'):
    try: s = open(f).read(); c = open(f.replace('status', 'cgroup')).read()
    except OSError: continue
    m = re.search(r'^NSpid:\s+(\d+)\s.*?(\d+)$', s, re.M)
    if m and m[2] == want and cid in c: print(m[1]); break
