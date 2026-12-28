#!/bin/bash
# scan.sh <slot dir>: which damage gives the "incomplete or altered" error
cd ~/.orca-remote || exit 1
C=$PWD/labscan; rm -rf "$C"; cp -a "$1" "$C"; rm -f "$C"/.orcad-startup-qualified
if [ -x "$C/orcad" ]; then run=("$C/orcad"); else run=("$PWD/$(ls runtimes | sed 's|^|runtimes/|' | head -n 1)/bin/node" "$C/orcad-server.js"); fi
say() { o=$(ORCA_BACKGROUND_LAUNCH=1 timeout 60 "${run[@]}" --orcad-profile-state-preflight 11111111-1111-4111-8111-111111111111 2>&1); c=$?; if grep -q 'incomplete or altered' <<<"$o"; then echo "INCOMPLETE"; elif [ $c = 0 ]; then if grep -q "\"artifactVersion\":\"$(tr -d "\n" < "$C/.version")\"" <<<"$o"; then echo starts; else echo CHANGED; fi; else echo "other: exit $c $(grep -iE 'error|cannot|not' <<<"$o" | head -n 1 | cut -c1-140)"; fi; }
echo "none - $(say)"
n=0; while IFS= read -r f; do
  case $f in mobile-web/*) n=$((n+1)); [ $n -gt 2 ] && continue;; esac
  mv "$C/$f" "$C/.labkeep"; echo "missing $f $(say)"
  cp -p "$C/.labkeep" "$C/$f"; python3 - "$C/$f" <<'P'
import os,sys
p=sys.argv[1]; s=os.path.getsize(p)
with open(p,'r+b') as h:
    h.seek(s//2); b=h.read(1); h.seek(s//2); h.write(bytes([b[0]^1]) if b else b'x')
P
  echo "altered $f $(say)"; mv -f "$C/.labkeep" "$C/$f"
done < <(cd "$C"; find . -type f ! -path './.orcad-*' ! -name '*.log*' ! -name '.install-complete' ! -name .labkeep | sed 's|^\./||' | sort)
rm -rf "$C"
