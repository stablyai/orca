#!/bin/bash
# slow.sh COPY HOME OUT: what a stuck, a loading and an ordinary Bun get, through the real launch code. No disk limit here.
set -u; L=$(cd "$(dirname "$0")"; pwd); C=$1 H=$2 O=$3; N=$C/resources/node-runtime/bin/node; mkdir -p $H; rm -f $O; cp $L/slow.old.txt $H/old.mjs; cp $L/slow.new.txt $H/new.mjs
REAL=$C/resources/runtime/bun-aot/orca-runtime; [ -s $H/big ] || head -c 64M /dev/urandom > $H/big; sync $H/big
fake() { d=$H/fake/$1/resources; rm -rf $H/fake/$1; mkdir -p $d/runtime/bun-aot; ln -s $C/resources/bin $d/bin; cat > $d/runtime/bun-aot/orca-runtime; chmod +x $d/runtime/bun-aot/orca-runtime; }
cat > $H/load.py <<'X'
import os, sys, time
f = os.open(sys.argv[1], os.O_RDONLY); os.posix_fadvise(f, 0, 0, os.POSIX_FADV_DONTNEED); os.posix_fadvise(f, 0, 0, os.POSIX_FADV_RANDOM); t = time.time(); i = 0
while time.time() - t < float(sys.argv[2]): os.pread(f, 4096, i * 40960); i += 1; time.sleep(.1)
if sys.argv[3] == 'hang': time.sleep(1000)
os.execv(sys.argv[3], sys.argv[3:])
X
fake hang <<< $'#!/bin/sh\nexec sleep 1000'; fake spin <<< $'#!/bin/sh\nwhile :; do :; done'; fake stopped <<< $'#!/bin/sh\nkill -STOP $$'
fake pipe <<< $'#!/bin/sh\nrm -f $0.f; mkfifo $0.f; exec 3<>$0.f; exec dd if=/dev/zero bs=64k status=none >&3'
fake load6 <<< "#!/bin/sh
exec python3 -I $H/load.py $H/big 6 $REAL \"\$@\""
fake loads <<< "#!/bin/sh
exec python3 -I $H/load.py $H/big 1000 hang"
fake load3hang <<< "#!/bin/sh
exec python3 -I $H/load.py $H/big 3 hang"
# Only hosts that this script's own daemons left behind.
clean() { for p in $(pgrep -f "^$C/resources/bin/orca-terminal-host --listen $H/"); do kill -9 $p; done; rm -rf $H/u-*/ud/run; }
one() { t=$1 b=$2 u=$3; shift 3; env -i PATH=/usr/bin:/bin HOME=$H/u-$u LANG=C.UTF-8 ORCA_TELEMETRY_DISABLED=1 DO_NOT_TRACK=1 ORCA_BACKGROUND_LAUNCH=1 AGAIN=${AGAIN:-} timeout 90 $N $L/slow.mjs $H/$b.mjs $H/u-$u $C "$@" | sed "s/^{/{\"test\":\"$t\",/" | tee -a $O; clean; }
link() { mkdir -p $H/u-$1; ln -sfn $H/fake $H/u-$1/fake; rm -rf $H/u-$1/ud; }
for k in hang spin pipe stopped load3hang; do for b in old new; do link s; one stuck $b s $k; done; done
link s; one slow old s load6; link s; one slow new s load6
link t; AGAIN=1 one miss-1 new t loads; one miss-2 new t loads; one then-off new t real
link t; one miss-1 new t loads; one then-good new t real; one miss-again new t loads
link g; one gate-5s new g loads 5000; link g; one gate-1s new g loads 1000; link g; one handover new g load6 none
for i in $(seq ${ORD:-20}); do for b in old new; do link o; one ordinary $b o real; done; done
