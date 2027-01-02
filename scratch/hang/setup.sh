#!/bin/bash
# The two servers built by this run, and the tools the cases need.
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
sudo -E apt-get update -qq
sudo -E apt-get install -y -qq openssh-server gdb sshfs nfs-kernel-server xfsprogs btrfs-progs sqlite3 dmsetup iproute2 iptables >/dev/null
sudo -E apt-get install -y -qq "linux-modules-extra-$(uname -r)" >/dev/null 2>&1 || echo 'no extra kernel modules'
for m in dm-delay nfsd nfs xfs btrfs overlay fuse; do sudo modprobe "$m" && echo "module $m ok" || echo "module $m MISSING"; done
sudo mkdir -p /rel/bun /rel/node /probe-out /k
sha256sum built/bun/*.tar.gz built/node/*.tar.gz
for kind in bun node; do sudo tar -xzf built/$kind/*.tar.gz -C /rel/$kind; done
cat /rel/bun/*/orcad/.version /rel/node/*/orcad/.version; echo "aot=$(cat /rel/bun/*/orcad/.aot)"
sudo ssh-keygen -q -t ed25519 -N '' -C probe -f /k/id
sudo mkdir -p /run/sshd && sudo /usr/sbin/sshd -p 2222 -o MaxStartups=200:30:400 -o MaxSessions=60
uname -r; nproc; free -m | head -2; df -h / | tail -1; sudo systemctl start nfs-kernel-server || sudo service nfs-kernel-server start; cat /proc/fs/nfsd/versions || true
echo '== may a user read the counters of an own ended child?'
bash -c 'sleep 0.2 & exec sleep 3' & sleep 1
for p in /proc/[0-9]*; do [ "$(sed 's/.*) //' "$p/stat" 2>/dev/null | cut -c1)" = Z ] && { stat -c '%n owner %U' "$p/io"; grep wchar "$p/io" && echo readable || echo unreadable; }; done || true
