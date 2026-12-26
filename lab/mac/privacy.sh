#!/bin/bash
# Launches stand-in servers over real SSH the way Orca does, then ends the session. Only reads TCC.
set -uo pipefail
W="$HOME/lab"; mkdir -p "$W/bin" "$W/res"; HERE="$(cd "$(dirname "$0")" && pwd)"
sw_vers; uname -m; csrutil status
echo "== existing grants (read only)"
for db in "/Library/Application Support/com.apple.TCC/TCC.db" "$HOME/Library/Application Support/com.apple.TCC/TCC.db"; do
  echo "-- $db"; sudo sqlite3 "file:$db?mode=ro" "select service,client,client_type,auth_value from access where client like '%ssh%' or client like '%node%' or client like '%bun%' or client like '%orca%'" 2>&1 | sort | head -60
done
swiftc -O "$HERE/probe.swift" -o "$W/bin/probe" 2>&1 | grep -v warning | head
case "$(uname -m)" in arm64) A=arm64;; *) A=x64;; esac
# 1. the pinned Node, as hosts get it
V="$(sed -n "s/^  version: '\(.*\)',/\1/p" src/shared/node-runtime/node-runtime-pin.ts | head -1)"
curl -fsSL "https://nodejs.org/dist/v$V/node-v$V-darwin-$A.tar.gz" | tar -xz -C "$W" && cp "$W/node-v$V-darwin-$A/bin/node" "$W/bin/node"
# 2. an unsigned (ad hoc) Bun AOT program, as our build makes before signing
(cd "$W" && npm pack --silent "@oven/bun-darwin-$( [ $A = arm64 ] && echo aarch64 || echo x64-baseline)@$(cat "$OLDPWD/config/.bun-version")" | xargs tar -xzf ) && mv "$W/package/bin/bun" "$W/bin/bun"
"$W/bin/bun" build "$HERE/server.cjs" --compile --aot --outfile "$W/bin/bun-adhoc" || "$W/bin/bun" build "$HERE/server.cjs" --compile --outfile "$W/bin/bun-adhoc"
# 3. Orca's signed Bun program and signed Node helper, from the published app
SUF=$([ $A = arm64 ] && echo -arm64-mac.zip || echo -mac.zip)
gh release download v1.4.323 --repo "$GITHUB_REPOSITORY" --pattern "Orca-1.4.323$SUF" --dir "$W" && ditto -x -k "$W/Orca-1.4.323$SUF" "$W/app"
cp "$W/app/Orca.app/Contents/Resources/runtime/bun-aot/orca-runtime"* "$W/bin/"
for f in node bun bun-adhoc orca-runtime; do echo "== $f"; ls -l "$W/bin/$f"; codesign -dvv "$W/bin/$f" 2>&1 | grep -E 'Identifier|Authority|flags|Signature|Timestamp'; xcrun vtool -show-build "$W/bin/$f" | grep -E 'minos|sdk' | paste -sd' '; dwarfdump --uuid "$W/bin/$f"; spctl -a -t exec -vv "$W/bin/$f" 2>&1 | head -3; done
echo "== real sshd"
sudo launchctl enable system/com.openssh.sshd; sudo launchctl bootstrap system /System/Library/LaunchDaemons/ssh.plist 2>&1; sudo systemsetup -setremotelogin on 2>&1 | head -2
mkdir -p ~/.ssh; ssh-keygen -q -t ed25519 -N '' -f "$W/key"; cat "$W/key.pub" >> ~/.ssh/authorized_keys; chmod 700 ~/.ssh; chmod 600 ~/.ssh/authorized_keys
S="ssh -i $W/key -o StrictHostKeyChecking=no -o BatchMode=yes $USER@127.0.0.1"
$S 'echo ssh works; ps -o pid,ppid,comm -p $PPID' || exit 1
echo "== quarantine on files that arrive over SSH"
$S "cat > $W/bin/arrived" < "$W/bin/bun-adhoc"; scp -q -i "$W/key" -o StrictHostKeyChecking=no "$W/bin/bun-adhoc" "$USER@127.0.0.1:$W/bin/arrived-scp"; xattr -l "$W/bin/arrived" "$W/bin/arrived-scp"; echo "(end of xattrs)"
GW="$(route -n get default | awk '/gateway/{print $2}')"; LAN="$GW:53"; echo "lan target $LAN"; nc -z -G 3 "$GW" 53; echo "nc: $?"
wait_for() { for _ in $(seq 60); do [ -s "$1" ] && return 0; sleep 0.5; done; echo "MISSING $1"; return 1; }
run() {
  local name=$1; shift; local out="$W/res/$name"; mkdir -p "$out"; local t0; t0=$(date '+%Y-%m-%d %H:%M:%S')
  # The same shape as orcadLaunchCommand's nohup tail.
  $S "umask 077; { trap - EXIT; exec nohup $* $out $W/bin/probe $LAN; } > $out/ready 2>> $out/log < /dev/null & echo launched \$!; echo \$PPID > $out/sshd; sleep 45" &
  local ssh=$!; wait_for "$out/pid"; touch "$out/go-live"; wait_for "$out/server-live.json"; wait_for "$out/shell-live.json"; sleep 1
  local sshd; sshd=$(cat "$out/sshd"); kill $ssh; wait $ssh 2>/dev/null
  for _ in $(seq 100); do kill -0 "$sshd" 2>/dev/null || sudo kill -0 "$sshd" 2>/dev/null || break; sleep 0.5; done
  # sshd's privileged parent goes last.
  sleep 3; ps -axo pid,ppid,comm | grep -E 'sshd' | grep -v grep
  touch "$out/go-dead"; wait_for "$out/server-dead.json"; wait_for "$out/shell-dead.json"; sleep 2
  touch "$out/go-stop"; sleep 1; cat "$out/log" 2>/dev/null | head -5
  sudo log show --start "$t0" --style compact --info --debug --predicate 'subsystem == "com.apple.TCC" OR (process IN {"nehelper","UserEventAgent"} AND eventMessage CONTAINS[c] "network")' 2>/dev/null | grep -E 'AttributionChain|AUTHREQ_(ATTRIBUTION|RESULT|PROMPTING)|signing identifier|LocalNetwork|local network' | cut -c1-900 > "$out/tcc.log"
  echo "== $name"; for f in server-live server-dead shell-live shell-dead; do echo "$f $(cat "$out/$f.json")"; done; echo "shell read live: $(cat "$out/shell-read-live") / dead: $(cat "$out/shell-read-dead")"
}
chmod +x "$W/bin/"*
run node "$W/bin/node" "$HERE/server.cjs"
run bun-adhoc "$W/bin/bun-adhoc"
run bun-signed "$W/bin/orca-runtime" --orca-internal-child run-script "$HERE/server.cjs"
AG="$W/app/Orca.app/Contents/Helpers/Orca Agents.app/Contents/MacOS"; ln -sf "$AG" "$W/agents"; run node-as-orca "'$W/agents/Orca Agents'" "$HERE/server.cjs"
run node-again "$W/bin/node" "$HERE/server.cjs"
echo "== prompts"; grep -h PROMPT "$W"/res/*/tcc.log | head; wc -l "$W"/res/*/tcc.log
echo "== rows added by the test"
sudo sqlite3 "file:$HOME/Library/Application Support/com.apple.TCC/TCC.db?mode=ro" "select service,client,auth_value,datetime(last_modified,'unixepoch') from access order by last_modified desc limit 8"
echo "== first and second start"
for f in node bun-adhoc orca-runtime; do cp "$W/bin/$f" "$W/bin/fresh-$f"; [ $f = orca-runtime ] && cp "$W/bin/orca-runtime.libsqlite3.dylib" "$W/bin/fresh-orca-runtime.libsqlite3.dylib"; for i in 1 2 3; do python3 - "$W/bin/fresh-$f" "$f" <<'P'
import subprocess,sys,time
a={'node':['--version'],'bun-adhoc':None,'orca-runtime':['--orca-internal-child','sqlite-probe']}[sys.argv[2]]
if a is None: sys.exit()
t=time.time(); r=subprocess.run([sys.argv[1]]+a,capture_output=True,text=True); print(sys.argv[2],round((time.time()-t)*1000),'ms',r.stdout.strip()[:120],r.stderr.strip()[:200])
P
done; done
