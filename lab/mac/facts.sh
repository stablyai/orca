#!/bin/bash
# Sizes, macOS floors and identities of everything in both slots.
N=$1; B=$2
for d in "$N" "$B"; do echo "== $d"; du -sm "$d"; (cd "$d" && find . -type f -size +1M -exec ls -l {} + | awk '{print $5,$NF}' | sort -rn | head -14)
  find "$d" -type f | while read -r f; do file "$f" | grep -q Mach-O || continue; echo "${f#$d/} minos $(xcrun vtool -show-build "$f" | awk '/minos|version /{print $2}' | sort -u | paste -sd, -) $(codesign -dv "$f" 2>&1 | grep -E 'Identifier=|Signature=|TeamId' | paste -sd' ' -)"; done; done
for d in "$N" "$B"; do tar -cf /tmp/s.tar -C "$d" .; ls -l /tmp/s.tar | awk '{print "tar",$5}'; zstd -19 -T0 -q -f /tmp/s.tar -o /tmp/s.zst; ls -l /tmp/s.zst | awk '{print "zst",$5}'; gzip -9 -c /tmp/s.tar | wc -c | awk '{print "gz",$1}'; done
dwarfdump --uuid "$B/orcad"; strings -a "$B/orcad" | grep -m3 -iE '^/usr/lib/libsqlite|sqlite3.dylib'; otool -L "$B/orcad"
