#!/bin/bash
# One runner: KIND ssh|desktop, ROUND rotates the order.
set -u; red=0; free -m; swapon --show || true
if [ "$KIND" = ssh ]; then all=(node-324 node); else all=(node bun node-324 node2); fi
[ -n "${TRIAL:-}" ] && [ "$KIND" = ssh ] && all=(node-324)
[ -n "${TRIAL:-}" ] && [ "$KIND" = desktop ] && all=(bun node-324)
N=${#all[@]}; ROOT=$PWD
export DISPLAY=:99 PW_TEST_SCREENSHOT_NO_FONTS_READY=1 APPBIN=/opt/Orca/orca-ide REL=$HOME/rel
for i in $(seq 0 $((N-1))); do
  m=${all[$(( (i + ROUND) % N ))]}; v=$NEW; [ "$m" = node-324 ] && v=$OLD
  sudo rsync -a --delete "/pkg/$v/" /opt/Orca/; sync; echo 3 | sudo tee /proc/sys/vm/drop_caches >/dev/null
  L=$HOME/$KIND-$m; O=$HOME/out/$KIND-$((i+1))-$m; mkdir -p "$L/run" "$L/.config/orca" "$O"; chmod 700 "$L/run"; echo "=== $KIND $m on $v"; echo "$v $(sha256sum /opt/Orca/resources/app.asar | cut -c1-16)" > "$O/build.txt"
  if [ "$KIND" = ssh ]; then
    ssh-keygen -q -t ed25519 -N '' -f "$L/key"
    (cd lab/ui; VERSION=$v MODE=$m LABHOME=$L OUT=$O timeout 6000 node starts.mjs) || red=1
    docker rm -f h1 || true; for c in "OUTPUT -d" "INPUT -s"; do sudo iptables -D $c 172.30.0.11 -j DROP 2>/dev/null || true; done
  else
    a=node; [ "$m" = bun ] && a=bun
    XDG_RUNTIME_DIR=/run/user/$(id -u) LAB_XDG=/run/user/$(id -u) DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/$(id -u)/bus ARM=$a LABHOME=$L OUT=$O timeout 2700 node lab/rel324/deskmem.mjs < /dev/null || red=1
    pkill -9 -f daemon-entry || true
  fi
  pkill -9 -x orca-ide || true; pkill -9 -f orca-terminal-host || true; sleep 3
done; exit $red
