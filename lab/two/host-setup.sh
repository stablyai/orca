#!/bin/bash
# As root inside the Linux host: the same user and projects as in the containers. host-setup.sh <public key> <seed.sh> [port]
set -e
export DEBIAN_FRONTEND=noninteractive
apt-get update -qq; apt-get install -y -qq --no-install-recommends xz-utils openssh-server git procps curl ca-certificates python3 locales iproute2 >/dev/null
sed -i 's/# en_US.UTF-8/en_US.UTF-8/' /etc/locale.gen; locale-gen >/dev/null; mkdir -p /run/sshd
id tester >/dev/null 2>&1 || useradd -m -s /bin/bash tester
chmod 700 /home/tester; echo 'LANG=en_US.UTF-8' > /etc/environment
su tester -c "sh $2"
mkdir -p /home/tester/.ssh; cat "$1" > /home/tester/.ssh/authorized_keys; chown -R tester /home/tester/.ssh; chmod 700 /home/tester/.ssh; chmod 600 /home/tester/.ssh/authorized_keys
ssh-keygen -A
# A crash of any process of the host leaves its memory in /cores.
[ -z "$3" ] || { mkdir -p /cores; chmod 1777 /cores; sysctl -qw kernel.core_pattern=/cores/%e.%p kernel.print-fatal-signals=1; ulimit -c unlimited; printf '%s\n' 'tester soft core unlimited' 'tester hard core unlimited' >> /etc/security/limits.conf
  # The last memory map of every process, so that the address of a crash can be found in its own map and in those of the others.
  mkdir -p /maps; nohup bash -c 'while sleep 3; do for p in $(pgrep -u tester); do cat /proc/$p/maps > /maps/new 2>/dev/null; if [ -s /maps/new ]; then mv /maps/new /maps/$p; cut -d= -f1 /proc/$p/comm > /maps/$p.name 2>/dev/null; tr "\\0" " " < /proc/$p/cmdline 2>/dev/null | cut -c1-300 >> /maps/$p.name; fi; done; done' </dev/null >/dev/null 2>&1 & }
[ -z "$3" ] || /usr/sbin/sshd -p "$3" -o MaxStartups=100 -o UsePAM=yes
