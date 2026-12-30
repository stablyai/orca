#!/bin/bash
# As root on the host: what crashed, and where it was. Prints nothing of the memory but the stack and the registers.
ls -la /cores; ls /cores/* >/dev/null 2>&1 || exit 0
apt-get install -y -qq --no-install-recommends gdb file >/dev/null 2>&1
for c in /cores/*; do
  exe=$(file "$c" | grep -o "execfn: '[^']*'" | cut -d"'" -f2); echo "== $c $exe"
  gdb -batch -ex 'info registers' -ex 'thread apply all bt 30' -ex 'info proc mappings' "$exe" "$c" 2>&1 | grep -v '^warning' | tail -700
done
