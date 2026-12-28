#!/bin/bash
# LAB ONLY: copies of the `after` server with a broken helper. usage: variants.sh <lab dir>; prints the arms.
set -euo pipefail; S=$1/slots; N=$(cat "$S/after.name"); H=orcad-$N/bin/orca-process-query; T=$(mktemp -d)
echo 'int main(void){return 1;}' > "$T/exits.c"; printf '#include <unistd.h>\nint main(void){for(;;)pause();}\n' > "$T/hangs.c"
cc -o "$T/exits" "$T/exits.c"; cc -o "$T/hangs" "$T/hangs.c"
[ "$(uname -m)" = arm64 ] && K="missing noexec garbage exits hangs killed" || K="missing noexec garbage exits hangs arch"
arms=beforeA,afterA
for k in $K; do
  cp -cR "$S/after" "$S/v-$k"; f=$S/v-$k/$H; [ -x "$f" ]
  case $k in
    missing) rm "$f" ;;
    noexec) chmod 644 "$f" ;;
    garbage) head -c 4096 /dev/urandom > "$f" ;;
    exits | hangs) cat "$T/$k" > "$f.new"; chmod 755 "$f.new"; mv "$f.new" "$f"; codesign -f -s - "$f" ;;
    killed) codesign --remove-signature "$f" ;;
    arch) cat "$1/other-helper" > "$f.new"; chmod 755 "$f.new"; mv "$f.new" "$f" ;;
  esac
  if [ $k != hangs ]; then set +e; "$f" --version > "$T/o" 2>&1 < /dev/null; echo "$k: exit $?, $(head -c 200 "$T/o" | tr -cd '[:print:]')" >&2; set -e; fi
  arms=$arms,v-$k
done
python3 -I - "$S" "$N" $K <<'P'
import json,sys
p=sys.argv[1]+'/versions.json'; d=json.load(open(p))
for k in sys.argv[3:]: d['v-'+k]={'node':sys.argv[2]}
json.dump(d,open(p,'w'))
P
echo "$arms"
