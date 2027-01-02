#!/bin/bash
# What an ordinary account can read about the waits of its own processes, with and without hardening.
set -uo pipefail
here=$(cd "$(dirname "$0")" && pwd)
echo "kernel $(uname -r) $(uname -m) kptr=$(cat /proc/sys/kernel/kptr_restrict) ptrace_scope=$(cat /proc/sys/kernel/yama/ptrace_scope 2>/dev/null) proc=$(findmnt -no OPTIONS /proc)"
sudo useradd -m waiter; sudo cp "$here/hold_lease.py" /tmp/hold_lease.py; sudo chmod 755 /tmp/hold_lease.py
cat > /tmp/sleepers.py <<'PY'
import ctypes, os, select, signal, socket, subprocess, sys, threading, time
def child(name, body):
    pid = os.fork()
    if pid == 0:
        body(); os._exit(0)
    print(name, pid, flush=True)
def epoll(): select.epoll().poll(1000)
def futex():
    l = threading.Lock(); l.acquire(); threading.Thread(target=l.acquire, daemon=True).start(); l.acquire()
def pipe(): os.read(os.pipe()[0], 1)
def fifo():
    os.mkfifo('/tmp/waiter.fifo'); open('/tmp/waiter.fifo').read()
def unix():
    a, b = socket.socketpair(); a.recv(1)
def tcp():
    s = socket.create_server(('127.0.0.1', 0)); s.accept()
def waitchild():
    p = subprocess.Popen(['sleep', '1000']); os.waitpid(p.pid, 0)
def nodump():
    ctypes.CDLL(None).prctl(4, 0, 0, 0, 0); signal.pause()
def lease(): open('/home/waiter/leased').read()
for name, body in dict(epoll=epoll, futex=futex, pipe=pipe, fifo=fifo, unix=unix, tcp=tcp, sleep=lambda: time.sleep(1000), pause=signal.pause, child=waitchild, poll=lambda: select.poll().poll(1000000), nodump=nodump, lease=lease).items():
    child(name, body)
time.sleep(1000)
PY
sudo -u waiter sh -c 'echo x > /home/waiter/leased'; echo 100000 | sudo tee /proc/sys/fs/lease-break-time >/dev/null
sudo python3 /tmp/hold_lease.py /home/waiter/leased 1000 & sleep 2
sudo -u waiter python3 /tmp/sleepers.py > /tmp/sleepers.txt & sleep 3
show() {
  echo "== $1"
  sudo -u waiter bash -c 'while read -r name pid; do for t in /proc/$pid/task/*; do printf "%s=%s(%s) " "$name" "$(cat $t/wchan 2>&1)" "$(grep -c ^wchar: /proc/$pid/io 2>/dev/null)"; done; done < /tmp/sleepers.txt; echo'
}
show default
sudo sysctl -qw kernel.kptr_restrict=2; show kptr_restrict=2
sudo sysctl -qw kernel.yama.ptrace_scope=3 2>/dev/null; show ptrace_scope=3
sudo mount -o remount,hidepid=2 /proc; findmnt -no OPTIONS /proc; show hidepid=2
