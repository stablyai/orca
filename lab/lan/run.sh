#!/bin/bash
# Can a server started over SSH reach the local network, during the session and after it ends? Everything lives in ~/orca-lan-check.
# Only with the owner's agreement. Needs Remote Login already on; never turns it on, never uses sudo, never answers a prompt.
set -uo pipefail
W=$HOME/orca-lan-check; K=$HOME/.ssh/authorized_keys; MARK=orca-lan-check-temporary; NODE_V=24.22.3 BUN_V=1.5.0
PKG_URL=${PKG_URL:-}; PKG_SHA=${PKG_SHA:-}
[ "${1:-}" = agreed ] || { echo "usage: run.sh agreed"; exit 2; }
[ "$(cd "$(dirname "$0")" && pwd)" = "$W" ] || { echo "must run from $W"; exit 2; }
HAD=0; [ -e "$K" ] && HAD=1
facts() { [ -e "$K" ] && { stat -f '%Sp %u %g %z bytes' "$K"; shasum -a 256 < "$K"; ls -le@ "$K" | tail -n +2; } || echo absent; }
ours() { ps -axww -o pid=,args= | grep -F "$W/" | grep -vE "grep -F|run\.sh"; }
DOG=; ARMED=0
# The far end of a session: a sleep whose number it wrote down.
stop_sleeper() { local p; p=$(cat "$1"); [ "$(ps -o comm= -p "$p" 2>/dev/null)" = sleep ] && kill "$p"; rm -f "$1"; }
cleanup() {
  trap '' INT TERM HUP
  [ -n "$DOG" ] && { pkill -P "$DOG"; kill "$DOG"; } 2>/dev/null
  touch "$W"/res/*/go-stop 2>/dev/null; sleep 2; for f in "$W"/res/*/sleeper; do [ -f "$f" ] && stop_sleeper "$f"; done
  for sig in TERM KILL; do
    # Only programs that run from the test folder.
    ours | awk '{print $1}' | while read -r p; do kill -$sig "$p" 2>/dev/null; done; sleep 3
  done
  if [ $ARMED = 1 ]; then
    if grep -q "$MARK" "$K" 2>/dev/null; then grep -v "$MARK" "$K" > "$W/keys.new"; cat "$W/keys.new" > "$K"; fi
    if [ $HAD = 0 ]; then [ -s "$K" ] || rm -f "$K"; else touch -r "$W/keys.before" "$K"; fi
  fi
  echo "== cleanup"; if [ $HAD = 1 ]; then cmp "$W/keys.before" "$K" && echo "authorized_keys: byte-identical"; else [ -e "$K" ] && echo "authorized_keys: STILL THERE" || echo "authorized_keys: absent, as before"; fi
  if [ "$(facts)" = "$BEFORE" ]; then echo "authorized_keys: same permissions, size, hash and attributes"; else echo "authorized_keys DIFFERS"; echo "before: $BEFORE"; echo "after: $(facts)"; fi
  echo "processes from the folder: $(ours | wc -l | tr -d ' ')"; ours
  cd "$HOME" || exit 1; rm -rf "$W"; [ -e "$W" ] && echo "folder STILL THERE" || echo "folder removed"; echo CHECK-FINISHED
}
BEFORE=$(facts); trap cleanup EXIT; trap 'exit 130' INT TERM HUP
echo "authorized_keys before: $BEFORE"
nc -z -G 3 127.0.0.1 22 2>/dev/null || { echo "Remote Login is off. Stopping."; exit 3; }
[ -d "$HOME/.ssh" ] && [ ! -L "$K" ] || { echo "~/.ssh is missing or authorized_keys is a link. Stopping."; exit 5; }
if [ $HAD = 1 ]; then
  if grep -q "$MARK" "$K"; then echo "an old test line is there. Stopping."; exit 7; fi
  if [ -s "$K" ] && [ -n "$(tail -c 1 "$K")" ]; then echo "authorized_keys has no final new line. Stopping."; exit 8; fi
  cp -p "$K" "$W/keys.before"
fi
# Never longer than 12 minutes, whatever hangs.
( sleep 720; kill -TERM $$ ) > /dev/null 2>&1 & DOG=$!
sw_vers; uname -m; csrutil status; mkdir "$W/bin" "$W/res" "$W/get" "$W/home" "$W/proj"; cd "$W/get" || exit 1
curl -fsSL -m 120 "https://nodejs.org/dist/v$NODE_V/node-v$NODE_V-darwin-arm64.tar.gz" | tar -xz && cp "node-v$NODE_V-darwin-arm64/bin/node" "$W/bin/node" || exit 1
curl -fsSL -m 120 "https://registry.npmjs.org/@oven/bun-darwin-aarch64/-/bun-darwin-aarch64-$BUN_V.tgz" | tar -xz && HOME=$W/home ./package/bin/bun build "$W/stand-in.cjs" --compile --outfile "$W/bin/bun-server" > /dev/null || exit 1
swiftc -O "$W/probe.swift" -module-cache-path "$W/get/swift" -o "$W/bin/probe" 2>&1 | grep error; [ -x "$W/bin/probe" ] || exit 1
cd "$W" || exit 1; ssh-keygen -q -t ed25519 -N '' -C "$MARK" -f "$W/key"
ARMED=1; ( umask 077; echo "from=\"127.0.0.1\",no-pty,no-port-forwarding,no-agent-forwarding,no-X11-forwarding $(cat "$W/key.pub")" >> "$K" )
S=(ssh -F /dev/null -i "$W/key" -o IdentitiesOnly=yes -o IdentityAgent=none -o BatchMode=yes -o ConnectTimeout=10 -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o LogLevel=ERROR "$(id -un)@127.0.0.1")
"${S[@]}" true || { echo "SSH login with the test key failed. Stopping."; exit 10; }
T0=$(date '+%Y-%m-%d %H:%M:%S'); GW=$(route -n get default | awk '/gateway/{print $2}')
# Asked over SSH, so that Orca's own entry in the Local Network list is never touched.
PORT=$("${S[@]}" "for p in 53 80 443; do nc -z -G 3 $GW \$p 2>/dev/null && { echo \$p; break; }; done")
[ -n "$PORT" ] || { echo "the router answers on none of 53, 80, 443. Stopping."; exit 11; }
waitfor() { for _ in $(seq "${2:-60}"); do [ -s "$1" ] && return 0; sleep 0.5; done; echo "missing $(basename "$1")"; return 1; }
short() { "$W/bin/node" -e 'const o=JSON.parse(require("fs").readFileSync(process.argv[1]));const d=Object.entries(o.decisions);const n=(v)=>d.filter((x)=>x[1]===v).map((x)=>x[0]).join(" ")||"none";console.log("   asker:",o.probe.path.replace(process.env.HOME,"~"),"| server:",o.server.path.replace(process.env.HOME,"~"),"held responsible:",o.server.responsiblePath.replace(process.env.HOME,"~"),"\n   granted:",n("granted"),"| denied:",n("denied"),"| undecided:",d.filter((x)=>x[1]==="undecided").length)' "$1" 2>&1; }
end_session() { kill "$1"; wait "$1" 2>/dev/null; stop_sleeper "$2/sleeper"; sleep 15; }
run() { # run <name> <command>
  local n=$1 o=$W/res/$1; mkdir "$o"
  "${S[@]}" "umask 077; { trap - EXIT; exec nohup $2 $o $GW $PORT $W/bin/probe; } > $o/log 2>&1 < /dev/null & sleep 60 & echo \$! > $o/sleeper; wait \$!" & local s=$!
  waitfor "$o/pid"; touch "$o/go-live"; waitfor "$o/server-live"; waitfor "$o/shell-live"; end_session $s "$o"
  touch "$o/go-dead"; waitfor "$o/server-dead"; waitfor "$o/shell-dead"
  echo "RESULT $n: server during=$(cat "$o/server-live") after=$(cat "$o/server-dead") | its child during=$(cat "$o/shell-live") after=$(cat "$o/shell-dead")"
  for q in ask-live ask-dead shell-ask-dead; do echo "  $q"; short "$o/$q"; done; touch "$o/go-stop"; sleep 1
}
run node "$W/bin/node $W/stand-in.cjs"
run bun "$W/bin/bun-server"
run node-again "$W/bin/node $W/stand-in.cjs"
codesign -dv "$W/bin/bun-server" 2>&1 | grep -E 'Signature|flags'
real() {
  [ -n "$PKG_URL" ] || { echo "RESULT real server: skipped, no package"; return; }
  "${S[@]}" "curl -fsS -m 50 -o $W/get/pkg.tgz $PKG_URL"; [ "$(shasum -a 256 < "$W/get/pkg.tgz" | cut -d' ' -f1)" = "$PKG_SHA" ] || { echo "RESULT real server: skipped, the package did not arrive whole"; return; }
  mkdir "$W/srv"; tar -xzf "$W/get/pkg.tgz" -C "$W/srv" --strip-components=1; local o=$W/res/real exe=$W/srv/orcad/orcad; mkdir "$o"; [ -x "$exe" ] || { echo "no server program"; return; }
  # The server looks for Orca.app to use as its browser and may ask the keychain. Here it can do neither, nor write outside this folder.
  cat > "$W/box.sb" <<B
(version 1)(allow default)
(deny file-read* file-write* process-exec* (subpath "/Applications/Orca.app") (subpath "$HOME/Applications") (subpath "$HOME/.orca"))
(deny process-exec* (literal "/usr/bin/security") (literal "/usr/bin/open") (literal "/usr/bin/osascript"))
(deny mach-lookup (global-name "com.apple.SecurityServer") (global-name "com.apple.securityd.xpc"))
(deny file-write* (require-not (require-any (subpath "$W") (subpath "/private/tmp") (subpath "/private/var/folders") (subpath "/dev"))))
B
  echo : > "$W/home/.bash_profile"
  "${S[@]}" "umask 077; { trap - EXIT; exec env -i HOME=$W/home USER=$(id -un) SHELL=/bin/bash PATH=/usr/bin:/bin:/usr/sbin:/sbin LANG=en_US.UTF-8 ORCA_USER_DATA=$W/u ORCA_ORCAD_MANAGED_ACTIVATION_ROOT=$W/act ORCA_BACKGROUND_LAUNCH=1 ORCA_TELEMETRY_DISABLED=1 DO_NOT_TRACK=1 nohup sandbox-exec -f $W/box.sb $exe --json --bind 127.0.0.1 --port 0; } > $o/log 2> $o/err < /dev/null & sleep 120 & echo \$! > $o/sleeper; wait \$!" & local s=$!
  for _ in $(seq 120); do grep -q orca_server_ready "$o/log" 2>/dev/null && break; sleep 0.5; done
  grep -q orca_server_ready "$o/log" || { echo "RESULT real server: did not start"; tail -5 "$o/err"; kill $s; return; }
  local pid; pid=$(ps -axww -o pid=,args= | grep -F "$exe --json" | grep -vE 'grep|sandbox-exec|ssh ' | awk 'NR==1{print $1}')
  echo "RESULT real server: started, pid found: ${pid:+yes}"; echo "  during the session:"; "${S[@]}" "$W/bin/node $W/ask.cjs $W/u $W/proj $GW $PORT"; end_session $s "$o"
  echo "  after the session ended:"; "$W/bin/node" "$W/ask.cjs" "$W/u" "$W/proj" "$GW" "$PORT"; "$W/bin/probe" "$pid" > "$o/ask"; short "$o/ask"
  "$W/bin/node" -e 'const l=require("fs").readFileSync(process.argv[1],"utf8").split("\n").find((x)=>x.includes("orca_server_ready"));const h=JSON.parse(l).health;console.log("  health:",JSON.stringify(h).slice(0,300))' "$o/log"
  codesign -dv "$exe" 2>&1 | grep -E 'Identifier|Signature|flags'; grep -iE "error|warn|denied" "$o/err" | cut -c1-200 | head -6; kill "$pid"; sleep 3
}
real
echo "== what macOS logged about our programs (read without sudo)"
log show --start "$T0" --style compact --info --predicate '(process IN {"nehelper","UserNotificationCenter","UserEventAgent","tccd","NotificationCenter"}) AND (eventMessage CONTAINS "orca-lan-check" OR eventMessage CONTAINS[c] "local network" OR eventMessage CONTAINS[c] "LocalNetwork")' 2>&1 | cut -c1-260 | tail -12
