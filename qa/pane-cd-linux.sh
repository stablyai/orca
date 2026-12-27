#!/bin/bash
# Where a WSL pane's cd lands on a share mounted at an odd path: $1 = folder with main.sh and fix.sh (the cd command of each version)
set -u; cmds=$1; bad=0
sudo apt-get -qq update >/dev/null 2>&1; sudo apt-get -qq install -y samba cifs-utils busybox dash  2>&1 | tail -3; sudo modprobe cifs || echo "no cifs module"
sudo mkdir -p /srv/data/project /srv/other/project /mnt /opt/stub /opt/home; sudo chmod -R 777 /srv/data /srv/other /opt/home
printf '[global]\nmap to guest = Bad User\n[t]\npath=/srv/data\nguest ok=yes\nread only=no\n[o]\npath=/srv/other\nguest ok=yes\nread only=no\n' | sudo tee /etc/samba/smb.conf >/dev/null; testparm -s 2>&1 | tail -12; sudo systemctl stop smbd; sudo mkdir -p /run/samba; sudo smbd -D; for i in $(seq 20); do ss -ltn | grep -q ':445 ' && break; sleep 1; done; ss -ltn | grep ':445 ' || { echo 'SETUP: smbd is not listening'; sudo tail -20 /var/log/samba/log.smbd; exit 3; }
printf '#!/bin/sh\necho /mnt/q/\n' | sudo tee /opt/stub/wslpath >/dev/null; sudo chmod 755 /opt/stub/wslpath
share() { sudo mkdir -p "$1"; sudo mount -t cifs "//127.0.0.1/${2:-t}" "$1" -o guest,vers=3.0 || { echo "SETUP: no mount at $1"; exit 3; }; }
at() { # name, link target, where fix has to land, where main has to land
  sudo rm -f /mnt/q; [ "$2" = /mnt/q ] || sudo ln -s "$2" /mnt/q
  for v in main fix; do want=$3; [ $v = fix ] || want=$4
    for sh in dash bash "busybox sh"; do
      got=$(env -i PATH=/opt/stub:/usr/bin:/bin HOME=/opt/home $sh -c "$(cat "$cmds/$v.sh") && pwd" 2>/tmp/err)
      if [ "$got" = "$want" ]; then r=PASS; else r=FAIL; bad=1; fi
      printf '%s %-5s %-10s %-42s -> %s %s\n' "$r" "$v" "$sh" "$1" "$got" "$(head -c 90 /tmp/err | tr '\n' ' ')"
    done
  done
}
Q=/mnt/q/project H=/opt/home
share /srv/plain;                     at 'plain share, control' /srv/plain $Q $Q
share '/srv/Team Share';              at 'space' '/srv/Team Share' $Q $H
share '/srv/Team 2024';               at 'space, then digits' '/srv/Team 2024' $Q $H
share '/srv/a\b';                     at 'backslash' '/srv/a\b' $Q $H
share '/srv/a\040b';                  at 'backslash and digits in the name' '/srv/a\040b' $Q $H
share $'/srv/tab\tx';                 at 'tab' $'/srv/tab\tx' $Q $H
sudo mkdir -p $'/srv/new\nline'; sudo mount --bind /srv/plain $'/srv/new\nline';              at 'newline' $'/srv/new\nline' $Q $H
share '/srv/$(touch /opt/home/RAN) `touch /opt/home/RAN2` "q'"'"' %s'; at 'commands, quotes, percent' '/srv/$(touch /opt/home/RAN) `touch /opt/home/RAN2` "q'"'"' %s' $Q $H
sudo mkdir -p '/srv/Team Share/deep/project' 2>/dev/null; at 'folder inside the share' '/srv/Team Share/deep' $Q $H
share '/srv/Team 2024/project' o;     at 'another share mounted deeper' '/srv/Team 2024' $H $H
sudo mkdir -p '/srv/Linux Dir/project' '/srv/Bind Mount'; sudo mount --bind '/srv/Linux Dir' '/srv/Bind Mount'; at 'bind mount of a Linux folder' '/srv/Bind Mount' $H $H
at 'Linux folder' '/srv/Linux Dir' $H $H
grep cifs /proc/self/mountinfo | cut -c1-150
if ls /opt/home | grep RAN; then echo 'FAIL a path was run'; bad=1; else echo 'PASS nothing from a path was run'; fi
exit $bad
