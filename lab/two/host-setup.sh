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
[ -z "$3" ] || { mkdir -p /cores; chmod 1777 /cores; sysctl -qw kernel.core_pattern=/cores/%e.%p; ulimit -c unlimited; }
[ -z "$3" ] || /usr/sbin/sshd -p "$3" -o MaxStartups=100 -o UsePAM=yes
