#!/bin/bash
# LAB ONLY: stand-ins for the process reader. usage: broken.sh <dir> [other chip's helper]
set -euo pipefail; B=$1; mkdir -p "$B"; T=$(mktemp -d)
echo 'int main(void){return 1;}' > "$T/exits.c"; printf '#include <signal.h>\n#include <unistd.h>\nint main(void){kill(getpid(),SIGKILL);}\n' > "$T/killed.c"; printf '#include <unistd.h>\nint main(void){for(;;)pause();}\n' > "$T/hangs.c"
# Answers the greeting, then hangs or ends on the first read.
for k in stalls crashes; do [ $k = stalls ] && E='for(;;)pause();' || E='return 1;'
printf '#include <unistd.h>\nint main(void){unsigned char q[10],a[14]={0,0,0,10,1,0};int n=0;while(n<10){int r=read(0,q+n,10-n);if(r<=0)return 0;n+=r;}for(int i=0;i<4;i++)a[6+i]=q[6+i];write(1,a,14);if(read(0,q,1)<=0)return 0;%s}\n' "$E" > "$T/$k.c"; done
for k in exits killed hangs stalls crashes; do cc -o "$B/$k" "$T/$k.c"; done; head -c 4096 /dev/urandom > "$B/garbage"; [ -z "${2:-}" ] || cp "$2" "$B/arch"; chmod 755 "$B"/*
