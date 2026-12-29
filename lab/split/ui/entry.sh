#!/bin/sh
# Each start is a boot: containers otherwise show the runner's own boot id.
cat /proc/sys/kernel/random/uuid > /etc/lab-boot-id
mount --bind /etc/lab-boot-id /proc/sys/kernel/random/boot_id
[ -f /etc/ssh/ssh_host_ed25519_key ] || ssh-keygen -A
rm -rf /tmp/* /run/user/*
exec /usr/sbin/sshd -D -e -o MaxStartups=100 -o UsePAM=yes
