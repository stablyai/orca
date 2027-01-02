#!/bin/bash
# disk.sh: diagnosis, no verdict. 1) How long an update's unpack takes on slow disks. 2) What a cold daemon start reads from a disk held to 100 reads a second.
set -uo pipefail; cd "$(dirname "$0")/.."; W=$PWD O=$HOME/out P=$(ls $HOME/pkg/*.AppImage); chmod +x $P; mkdir -p $O $HOME/.cache/copy $HOME/un; export TMPDIR=/tmp
B=$(lsblk -no PKNAME $(findmnt -no SOURCE /) | head -1); { echo "disk $B"; uname -a; free -m; nproc; sha256sum $P; } | tee $O/host.txt
unpack() { # name round cached|cold limits...
  n=$1 r=$2 how=$3; shift 3; rm -rf $HOME/un/*; cp $P $HOME/un/next; chmod +x $HOME/un/next; sync; sudo sh -c 'echo 3 > /proc/sys/vm/drop_caches'; a=(); for p in "$@"; do a+=(-p "${p//DISK//dev/$B}"); done
  # "cached": the file is written again inside the limits first, as a download just did.
  sudo systemd-run --scope -q -p IOAccounting=1 -p MemoryAccounting=1 "${a[@]}" sudo -u $USER env HOW=$how bash -c '
    cd $HOME/un; f=next; [ $HOW = cached ] && { cp next fresh; chmod +x fresh; f=fresh; }
    mkdir x; cd x; s=$(date +%s%3N); nice -n 19 ../$f --appimage-extract > /dev/null; c=$?; e=$(date +%s%3N)
    echo "$c $((e-s)) $(du -sm squashfs-root | cut -f1) $(test -x squashfs-root/resources/bin/orca-ide && echo launcher)"' > /tmp/u 2>&1
  echo "$n $r $how $(tail -1 /tmp/u)" | tee -a $O/unpack.txt
}
for r in 1 2 3; do
  unpack free $r cached
  unpack hdd $r cached "IOReadIOPSMax=DISK 100" "IOWriteIOPSMax=DISK 100" "IOReadBandwidthMax=DISK 100M" "IOWriteBandwidthMax=DISK 100M"
  unpack hdd-cold $r cold "IOReadIOPSMax=DISK 100" "IOWriteIOPSMax=DISK 100" "IOReadBandwidthMax=DISK 100M" "IOWriteBandwidthMax=DISK 100M"
  unpack hdd-1g $r cached "IOReadIOPSMax=DISK 100" "IOWriteIOPSMax=DISK 100" "IOReadBandwidthMax=DISK 100M" "IOWriteBandwidthMax=DISK 100M" MemoryMax=1G
  unpack slow30-1g $r cached "IOReadBandwidthMax=DISK 30M" "IOWriteBandwidthMax=DISK 30M" MemoryMax=1G
  unpack onecpu $r cached CPUQuota=100%
done; rm -rf $HOME/un
(cd $HOME/.cache/copy && $P --appimage-extract > /dev/null); R=$HOME/.cache/copy/squashfs-root; E=$R/resources/app.asar.unpacked/out/main/daemon-entry.js
N=$R/resources/node-runtime/bin/node T=$R/resources/runtime/bun-aot/orca-runtime H=$R/resources/bin/orca-terminal-host; ls -l $N $T $H $E || exit 1
G=/sys/kernel/tracing; sudo sh -c "echo 65536 > $G/buffer_size_kb; echo 1 > $G/events/filemap/mm_filemap_add_to_page_cache/enable"
export PKG=$R ENTRY=$E
for w in node bun; do x=$N; [ $w = bun ] && x=$T; STARTONLY=1 WAIT=60000 bash lab/run.sh $w $x warm > /dev/null; done
for r in 1 2; do for k in node bun; do x=$N; [ $k = bun ] && x=$T; n=$k-$r
  python3 -I lab/forget.py $R $x $H; sudo sh -c "echo > $G/trace"
  sudo systemd-run --scope -q -p "IOReadIOPSMax=/dev/$B 100" sudo -u $USER env "HOME=$HOME" "PATH=$PATH" "PKG=$R" "ENTRY=$E" TMPDIR=/tmp STARTONLY=1 WAIT=60000 bash lab/run.sh $k $x $n > /dev/null 2> $O/$n.err || echo "FAILED $n"
  sudo cat $G/trace > /tmp/t; grep -c . /tmp/t; python3 -I lab/reads.py /tmp/t $R $x $HOME/.cache/blp/r/$n/result.json | tee $O/reads-$n.txt; done; done
