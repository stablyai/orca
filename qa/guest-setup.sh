#!/bin/bash
# runs as root in a throwaway distro: user u, git, Node for the stand-in agent
set -e
id u >/dev/null 2>&1 || useradd -m -s /bin/bash u
printf '[user]\ndefault=u\n[boot]\nsystemd=false\n' > /etc/wsl.conf
for p in git curl xz-utils; do dpkg -s $p >/dev/null 2>&1 || need="$need $p"; done
[ -z "$need" ] || { apt-get update -qq; DEBIAN_FRONTEND=noninteractive apt-get install -y -qq $need >/dev/null; }
tar -xJf "$1" -C /usr/local --strip-components=1
node --version; git --version; uname -r
