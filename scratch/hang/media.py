"""The file systems and slow places the servers run on."""
import os, subprocess, sys, time
from lab import HERE, KEY, sh
PORTS = iter(range(23100, 23900))

def image(name, mkfs, size='4G', options=''):
    """A file system of its own in a file on the runner's disk."""
    at = f'/media-probe/{name}'
    sh(f'mkdir -p {at} /images && truncate -s {size} /images/{name}.img && {mkfs} /images/{name}.img >/dev/null 2>&1')
    sh(f'mount -o loop{"," + options if options else ""} /images/{name}.img {at} && chmod 755 {at}')
    return at

def tmpfs(name, size='3G'):
    at = f'/media-probe/{name}'
    sh(f'mkdir -p {at} && mount -t tmpfs -o size={size},mode=755 tmpfs {at}')
    return at

def overlay(name):
    at, base = f'/media-probe/{name}', f'/overlay-probe/{name}'
    sh(f'mkdir -p {at} {base}/lower {base}/upper {base}/work && mount -t overlay overlay -o lowerdir={base}/lower,upperdir={base}/upper,workdir={base}/work {at} && chmod 755 {at}')
    return at

def relay(target, delay_ms=0, rate=0):
    port, stall = next(PORTS), None
    stall = f'/run/probe-stall-{port}'
    subprocess.Popen([sys.executable, f'{HERE}/relay.py', str(port), str(target), str(delay_ms), str(rate), stall])
    time.sleep(0.7)
    return port, stall

def nfs(name, backing, port=2049):
    at = f'/media-probe/{name}'
    sh(f'mkdir -p {at} {backing} && exportfs -o rw,insecure,no_root_squash,no_subtree_check,fsid={abs(hash(name)) % 100000 + 10} 127.0.0.1:{backing}')
    sh(f'mount -t nfs4 -o hard,port={port},nosharecache 127.0.0.1:{backing} {at} && chmod 755 {at}')
    return at

def sshfs(at, user, backing, port, options=''):
    sh(f'sshfs -p {port} -o IdentityFile={KEY},StrictHostKeyChecking=no,UserKnownHostsFile=/dev/null,allow_other,default_permissions,idmap=user'
       f'{"," + options if options else ""} {user}@127.0.0.1:{backing} {at}')
    return at

def slow_disk(name, delay_ms, size='3G'):
    """A disk on which every read and write takes delay_ms longer."""
    sh(f'mkdir -p /images && truncate -s {size} /images/{name}.img && mkfs.ext4 -q -F /images/{name}.img')
    loop = sh(f'losetup -f --show /images/{name}.img').strip()
    sectors = sh(f'blockdev --getsz {loop}').strip()
    def table(ms): return f'0 {sectors} delay {loop} 0 {ms}'
    sh(f'dmsetup create {name} --table "{table(0)}"')
    at = f'/media-probe/{name}'
    sh(f'mkdir -p {at} && mount /dev/mapper/{name} {at} && chmod 755 {at}')
    def slow(ms=delay_ms):
        sh(f'sync; umount {at}; dmsetup suspend {name}; dmsetup reload {name} --table "{table(ms)}"; dmsetup resume {name}; echo 3 > /proc/sys/vm/drop_caches; mount /dev/mapper/{name} {at}')
    return at, slow
