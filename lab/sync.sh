#!/bin/bash
# sync.sh APPIMAGE OUT: how long the added daemon start path blocks the app's thread. Hint, no verdict.
set -euo pipefail; cd "$(dirname "$0")"; C=$HOME/synccache/orca/appimage/aaaaaaaaaaaaaaaaaaaaaaaa; mkdir -p $C; chmod -R go-w $HOME/synccache; chmod go-w $HOME
cp sync.bundle.txt sync.bundle.mjs # the product code, bundled from 827435bd2abd
(cd $C; $1 --appimage-extract > /dev/null; mv squashfs-root bbbbbbbbbbbbbbbbbbbbbbbb); C=$C/bbbbbbbbbbbbbbbbbbbbbbbb; N=$C/resources/node-runtime/bin/node V=$(jq -r .version $C/resources/app.asar.unpacked/out/package.json)
B=$(lsblk -no PKNAME $(findmnt -no SOURCE /) | head -1)
run() { l=$1 n=$2 drop=$3; shift 3; sudo systemd-run --scope -q -p IOAccounting=1 "$@" sudo -u $USER env "HOME=$HOME" "PATH=$PATH" DROP=$drop $N sync.mjs $C $V $OUT $l $n; }
OUT=$2; run warm 20 ''; run cold 20 1; run cold-100-reads 10 1 -p "IOReadIOPSMax=/dev/$B 100"; run cold-25-reads 5 1 -p "IOReadIOPSMax=/dev/$B 25"
jq -s 'group_by(.label)[] | {label: .[0].label, n: length, ok: (map(select(.ok)) | length), syncMs: (map(.syncMs) | sort | {min: .[0], mid: .[length / 2 | floor], max: .[-1]}), allMsMax: (map(.allMs) | max)}' -c $OUT
[ $(jq -r 'select(.ok) | .label' $OUT | wc -l) = 55 ]; rm -rf $HOME/synccache
