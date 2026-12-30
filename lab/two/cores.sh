#!/bin/bash
# As root on the host: what crashed, and where it was. Prints nothing of the memory but the stack and the registers.
dmesg --time-format iso | grep segfault | sed 's/^/AT /'
python3 - <<'P'
import glob, os, re, subprocess
log = subprocess.run(['dmesg'], capture_output=True, text=True).stdout
maps = {}
for f in glob.glob('/maps/*[0-9]'):
    maps[os.path.basename(f)] = [l.rstrip() for l in open(f)]
name = lambda p: open(f'/maps/{p}.name').read().replace('\n', ' | ')[:200] if os.path.exists(f'/maps/{p}.name') else '?'
for m in re.finditer(r'(\S+)\[(\d+)\]: segfault at (\w+) ip (\w+) sp (\w+)', log):
    print('CRASH', m[0], name(m[2]))
    for what, a in (('ip', int(m[4], 16)), ('sp', int(m[5], 16))):
        for p, rows in maps.items():
            prev = None
            for l in rows:
                lo, hi = (int(x, 16) for x in l.split()[0].split('-'))
                if lo <= a < hi: print('  ', what, 'in the map of', p, '(its own)' if p == m[2] else '(ANOTHER process)', name(p), l)
                elif p == m[2] and prev and prev[1] <= a < lo: print('  ', what, 'in no memory of its own, between', prev[2], 'and', l)
                prev = (lo, hi, l)
P
ls -la /cores; ls /cores/* >/dev/null 2>&1 || exit 0
apt-get install -y -qq --no-install-recommends gdb file binutils >/dev/null 2>&1
for c in /cores/*; do
  exe=$(file "$c" | grep -o "execfn: '[^']*'" | cut -d"'" -f2); echo "== $c $exe"
  gdb -batch -ex 'info registers' -ex 'x/40gx $rsp' -ex 'x/8i $rip-16' -ex 'thread apply all bt 30' -ex "source /tmp/up/table.py" -ex 'info proc mappings' "$exe" "$c" 2>&1 | grep -v '^warning' | tail -700
done
