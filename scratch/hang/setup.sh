#!/bin/bash
# The published files of one release, checked against their published sums, and the tools the cases need.
set -euo pipefail
tag=$1 arch=$2
export DEBIAN_FRONTEND=noninteractive
sudo -E apt-get update -qq
sudo -E apt-get install -y -qq openssh-server gdb sshfs nfs-kernel-server xfsprogs btrfs-progs sqlite3 dmsetup iproute2 iptables >/dev/null
sudo -E apt-get install -y -qq "linux-modules-extra-$(uname -r)" >/dev/null 2>&1 || echo 'no extra kernel modules'
for m in dm-delay nfsd nfs xfs btrfs overlay fuse; do sudo modprobe "$m" && echo "module $m ok" || echo "module $m MISSING"; done
mkdir -p dl && cd dl
base=https://github.com/stablyai/orca/releases/download/$tag
for f in "orca-server-bun-linux-$arch.tar.zst" "orca-server-bun-linux-$arch.tar.zst.sha256" "orca-server-linux-$arch.tar.gz" orca-server-sha256sums.txt; do curl -fsSLO --retry 4 "$base/$f"; done
grep " orca-server-bun-linux-$arch.tar.zst\$" "orca-server-bun-linux-$arch.tar.zst.sha256" | sha256sum -c -
grep "orca-server-linux-$arch.tar.gz" orca-server-sha256sums.txt | sha256sum -c -
sudo mkdir -p /rel/bun /rel/node /probe-out /k
sudo tar --zstd -xf "orca-server-bun-linux-$arch.tar.zst" -C /rel/bun
sudo tar -xzf "orca-server-linux-$arch.tar.gz" -C /rel/node
cat /rel/bun/*/VERSION /rel/node/*/VERSION; echo "aot=$(cat /rel/bun/*/orcad/.aot)"
sudo ssh-keygen -q -t ed25519 -N '' -C probe -f /k/id
sudo mkdir -p /run/sshd && sudo /usr/sbin/sshd -p 2222 -o MaxStartups=200:30:400 -o MaxSessions=60
uname -r; nproc; free -m | head -2; df -h / | tail -1; sudo systemctl start nfs-kernel-server || sudo service nfs-kernel-server start; cat /proc/fs/nfsd/versions || true
echo '== may a user read the counters of an own ended child?'
bash -c 'sleep 0.2 & exec sleep 3' & sleep 1
for p in /proc/[0-9]*; do [ "$(sed 's/.*) //' "$p/stat" 2>/dev/null | cut -c1)" = Z ] && { stat -c '%n owner %U' "$p/io"; grep wchar "$p/io" && echo readable || echo unreadable; }; done || true
