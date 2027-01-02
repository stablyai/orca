#!/bin/bash
# The two servers built by this run, and the tools the cases need.
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
sudo -E apt-get update -qq
sudo -E apt-get install -y -qq openssh-server zstd gdb sshfs nfs-kernel-server xfsprogs btrfs-progs sqlite3 dmsetup iproute2 iptables >/dev/null
sudo -E apt-get install -y -qq "linux-modules-extra-$(uname -r)" >/dev/null 2>&1 || echo 'no extra kernel modules'
for m in dm-delay nfsd nfs xfs btrfs overlay fuse; do sudo modprobe "$m" && echo "module $m ok" || echo "module $m MISSING"; done
sudo mkdir -p /rel/bun /rel/node /rel/web /probe-out /k
sha256sum built/*/*
for kind in bun node; do
  sudo tar -xzf built/server-${kind}1-*/server.tar.gz -C /rel/$kind
  for v in 1 2; do sudo tar -xzOf built/server-$kind$v-*/server.tar.gz --wildcards '*/orcad/.version' | sudo tee /rel/$kind$v.version; echo; done
done
echo "aot=$(cat /rel/bun/*/orcad/.aot)"
for v in 1 2; do
  sudo mkdir /rel/template$v && sudo tar -xf built/server-node$v-*/template.tar -C /rel/template$v --strip-components=1
  gunzip -c built/server-bun$v-*/server.tar.gz > bun$v.tar && zstd -3 -T0 -q bun$v.tar
  sha256sum bun$v.tar.zst bun$v.tar | tee bun$v.tar.zst.sha256
  rm bun$v.tar && sudo mv bun$v.tar.zst* /rel/web/
done
sudo nohup python3 -m http.server 8099 --protocol HTTP/1.1 --bind 127.0.0.1 -d /rel/web >/dev/null 2>&1 &
sudo ssh-keygen -q -t ed25519 -N '' -C probe -f /k/id
# 2222 as the machine is set up, 2223 never drops a silent client, 2224 drops one after about a minute. Each keeps its own log.
many='-o MaxStartups=200:30:400 -o MaxSessions=60 -o LogLevel=VERBOSE'
sudo mkdir -p /run/sshd
sudo /usr/sbin/sshd -p 2222 $many -E /probe-out/sshd-2222.log
sudo /usr/sbin/sshd -p 2223 $many -o ClientAliveInterval=0 -E /probe-out/sshd-2223.log
sudo /usr/sbin/sshd -p 2224 $many -o ClientAliveInterval=15 -o ClientAliveCountMax=3 -E /probe-out/sshd-2224.log
sudo sh -c "sshd -T | grep -iE 'clientalive|tcpkeepalive' | tee /probe-out/sshd-settings.txt"
# For the desktop that uses the system's ssh.
sleep 1; sudo mkdir -p -m 700 /root/.ssh && ssh-keyscan -p 2222 127.0.0.1 2>/dev/null | sudo tee -a /root/.ssh/known_hosts | wc -l
uname -r; nproc; free -m | head -2; df -h / | tail -1; sudo systemctl start nfs-kernel-server || sudo service nfs-kernel-server start; cat /proc/fs/nfsd/versions || true
echo '== may a user read the counters of an own ended child?'
bash -c 'sleep 0.2 & exec sleep 3' & sleep 1
for p in /proc/[0-9]*; do [ "$(sed 's/.*) //' "$p/stat" 2>/dev/null | cut -c1)" = Z ] && { stat -c '%n owner %U' "$p/io"; grep wchar "$p/io" && echo readable || echo unreadable; }; done || true
