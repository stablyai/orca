#!/bin/bash
# SCRATCH, only on a disposable CI machine: the app is killed while a new server build hangs at start. How does the host recover?
# checks.sh <part>   Needs $LAB/{tpl1,tpl2,rel1}, V1, V2.
set -u; [ -n "${GITHUB_ACTIONS:-}" ] || exit 9; cd "$(git rev-parse --show-toplevel)" || exit 9; H=$PWD/lab/death
export LAB ORCA_BACKGROUND_LAUNCH=1 ORCA_TELEMETRY_DISABLED=1 DO_NOT_TRACK=1; MAC=; HOMES=/home; SW=linux-server; [ "$(uname)" = Darwin ] && { MAC=1; HOMES=/Users; SW=mac-server; }
W=src/main/managed-server/zz-lab.test.ts; R=$LAB/report-$1.txt; : > "$R"; touch "$LAB/log2.txt"
BG=src/main/managed-server/lifecycle/orcad-bun-background-install.ts
ON="{\"revision\":5,\"helpers\":{\"$SW\":{\"killSwitch\":false,\"rolloutPercent\":0}}}"
say() { echo "$@" | tee -a "$R"; }
die() { say "ABORTED: $*"; exit 1; }
# Every number handed to kill passes here: an empty or small one would signal a group or init.
exact() { [[ "${1:-}" =~ ^[1-9][0-9]*$ ]] && [ "$1" -gt 100 ] && [ "$1" != $$ ] || die "not a process number: '${1:-}'"; }
[ -f "$LAB/key" ] || ssh-keygen -q -t ed25519 -N '' -f "$LAB/key"
sudo mkdir -p /usr/local/lab; sudo cp "$(node -p process.execPath)" /usr/local/lab/node; sudo cp "$H/term.mjs" /usr/local/lab/; sudo chmod -R a+rX /usr/local/lab
as() { sudo -u "$LABUSER" -H env -i HOME="$HOMES/$LABUSER" USER="$LABUSER" PATH=/usr/bin:/bin:/usr/sbin:/sbin "$@"; }
term() { echo "terminal $1: $(as /usr/local/lab/node /usr/local/lab/term.mjs "$1" 2>&1 | tail -1)"; }
up() {
  export LABUSER=$1
  if [ $MAC ]; then
    sudo dscl . -create "/Users/$1"; sudo dscl . -create "/Users/$1" UserShell /bin/zsh; sudo dscl . -create "/Users/$1" UniqueID $((600 + $(dscl . -list /Users | wc -l)))
    sudo dscl . -create "/Users/$1" PrimaryGroupID 20; sudo dscl . -create "/Users/$1" NFSHomeDirectory "/Users/$1"; sudo dscl . -passwd "/Users/$1" "$(uuidgen)"; sudo dseditgroup -o edit -a "$1" -t user com.apple.access_ssh 2>/dev/null
  else sudo useradd -m -s /bin/bash "$1"; sudo usermod -p '*' "$1"; fi
  sudo mkdir -p "$HOMES/$1/.ssh"; sudo cp "$LAB/key.pub" "$HOMES/$1/.ssh/authorized_keys"; sudo chown -R "$1" "$HOMES/$1"; sudo chmod 700 "$HOMES/$1" "$HOMES/$1/.ssh"
  LABUID=$(id -u "$1") || die "no user"; [ "$LABUID" -gt 500 ] || die "user id $LABUID"
  for _ in $(seq 60); do ssh -i "$LAB/key" -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o IdentitiesOnly=yes -o BatchMode=yes "$1@127.0.0.1" true 2>"$LAB/ssh.err" && return; sleep .5; done; die "cannot log in: $(tail -2 "$LAB/ssh.err")"
}
# This user's servers: number, age, processor time, command.
servers() { ps axww -o uid=,pid=,etime=,time=,args= | awk -v u="$LABUID" '$1==u && $5 ~ /(node|orcad)$/ && /--json --bind/ {print $2, $3, $4, substr($0, index($0,$5))}'; }
pids() { servers | cut -d' ' -f1; }
short() { sed -E "s#$HOMES/[a-z0-9]+/.orca-remote/##g; s#(node-[0-9a-f]{6})[0-9a-f]+#\1#g; s#--(disable|wasm|max)[^ ]* ##g" | cut -c1-200 | sed 's/^/  /'; }
state() { servers | short | tee -a "$R"; (cd / && sudo ls "$HOMES/$LABUSER/.orca-remote") | grep orcad-0 | sed 's/^/  slot /' | tee -a "$R"; sudo grep -o '"crashes":.*' "$HOMES/$LABUSER/.orca-remote/orcad-runtime-fallback.json" 2>/dev/null | cut -c1-300 | tee -a "$R"; }
launch() { cp "$H/zz-lab.test.ts.txt" $W; grep -q bunBackgroundWork $BG || echo 'export const bunBackgroundWork = () => running.size' >> $BG; exec env -u SSH_AUTH_SOCK node config/scripts/test-runtime/execution-policy/run-vitest.mjs run --config config/vitest.config.ts $W --maxWorkers=1 > "$LAB/${VT:-vitest.txt}" 2>&1; }
SEEN=$(wc -l < "$LAB/log2.txt"); news() { tail -n +$((SEEN+1)) "$LAB/log2.txt" | grep -vE 'host key store|"phase":"(serving|terminals)"|^(HTTP|FETCH)' | cut -c1-700 | tee -a "$R"; SEEN=$(wc -l < "$LAB/log2.txt"); }
tidy() { rm -f $W; git checkout -q -- $BG; }
run() { (launch) || { say "VITEST FAILED"; tail -40 "$LAB/vitest.txt" | tee -a "$R"; }; news; tidy; }
expect() { local got; got=$(as /usr/local/lab/node /usr/local/lab/term.mjs running 2>&1 | tail -1); if [ "$got" = "$1" ]; then say "RUNNING $got, as expected"; else say "WRONG SERVER: $got, expected $1"; fi; }
family() { local c; echo "$1"; for c in $(ps ax -o pid=,ppid= | awk -v p="$1" '$2==p{print $1}'); do family "$c"; done; }
v() { export APPV=$1 TPL=$2 REL=rel1; }

death() { # death <old server's number> <new build>: starts the app, waits for the hang, kills only the app
  local old=$1 new=() app tree p a b; exact "$old"
  (launch) & app=$!; exact "$app"
  for _ in $(seq 480); do new=($(pids | grep -vx "$old")); [ ${#new[@]} -gt 0 ] && break; kill -0 "$app" 2>/dev/null || break; sleep .5; done
  [ ${#new[@]} = 1 ] || { news; servers | short; die "${#new[@]} new servers, expected one"; }
  exact "${new[0]}"; sleep 1; NEWPID=${new[0]}
  if [ $MODE = hang ]; then sleep 2; a=$(servers | awk -v p="${new[0]}" '$1==p{print $3}'); sleep 6; b=$(servers | awk -v p="${new[0]}" '$1==p{print $3}')
  [ -n "$b" ] && [ "$a" != "$b" ] || die "the new server is not busy: '$a' then '$b'"; say "new build $NEWPID is hanging: processor time $a, then $b six seconds later"; fi
  servers | grep "^${new[0]} " | grep -q "$2" || die "the new server is not $2: $(servers)"
  kill -0 "$app" 2>/dev/null || die "the app had already ended"
  servers | short | tee -a "$R"
  if ps -p "$old" > /dev/null; then say "OLD SERVER $old: still there when the app dies"; else say "OLD SERVER $old: already stopped when the app dies"; fi
  tree=$(family "$app"); for p in $tree; do exact "$p"; done; for p in $tree; do kill -9 "$p" 2>/dev/null; done
  KILLED=$(date +%s); as touch "$HOMES/$LABUSER/go"; wait "$app" 2>/dev/null; sleep 1; for p in $tree; do ps -p "$p" > /dev/null && die "$p of the app is still there"; done
  say "APP KILLED at $(date +%T) ($(echo "$tree" | wc -w | tr -d ' ') processes)"; news; tidy
  local phase; phase=$(sudo cat "$HOMES/$LABUSER/.orca-remote/.orcad-activation-transaction/transaction.json" 2>/dev/null | grep -o '"phase": *"[a-z-]*"'); say "journal: $phase"; [[ "$phase" = *snapshot-captured* ]] || die "the app died at another point"
}
watcher() { local last='' now; while sleep 3; do now=$(servers | awk '{print $1, ($0 ~ /\/orcad --json/ ? "bun" : "node")}' | tr '\n' ' '); [ "$now" = "$last" ] || echo "  +$(($(date +%s)-KILLED)) s servers: ${now:-none}"; last=$now; done; }
recover() { # recover <expected server> <terminal: yes|no>
  watcher > "$LAB/watch.txt" & local w=$!; exact "$w"
  rm -f "$LAB/second-stop"; local s=; if [ $SECOND ]; then (sleep 15; NAME="second desktop" PROFILE=p-second LOG=log-second.txt VT=vitest-second.txt CONNECTS=99 PAUSE=15000 UNTILSERVED=1500 UNTILFILE=$LAB/second-stop launch) & s=$!; fi
  say "-- next launch: connects every $((EVERY/1000)) s, for up to 25 minutes"; NAME="recovery" CONNECTS=999 PAUSE=$EVERY UNTILSERVED=1500 run
  say "RECOVERY ENDED $(($(date +%s)-KILLED)) s after the kill"; expect "$1"; [ "$2" = yes ] && say "$(term check)"; state
  if [ $s ]; then sleep 40; touch "$LAB/second-stop"; wait "$s" || say "VITEST FAILED (second desktop)"; say "-- the second desktop saw"; grep -vE "^(HTTP|FETCH)" "$LAB/log-second.txt" | cut -c1-330 | tee -a "$R"; expect "$1"; fi
  say "-- another launch, two connects: is the failed build tried again?"; NAME="after recovery" CONNECTS=2 run; expect "$1"; [ "$2" = yes ] && say "$(term check)"; state
  kill "$w"; wait "$w" 2>/dev/null; say "-- servers on the host after the kill"; tee -a "$R" < "$LAB/watch.txt"
}
one() { local n; n=$(pids); [ "$(echo "$n" | wc -w)" -eq 1 ] || die "expected one server, got '$n'"; echo "$n"; }
prep_bun() { up "$1"; export POLICY=$ON
  NAME="first connect" CONNECTS=1 run; say "$(term create)"; NAME="Bun installed beside it" CONNECTS=1 run; expect "node $V1"; }
prep_node() { up "$1"; export POLICY=''
  NAME="first connect" CONNECTS=1 run; expect "node $V1"; say "$(term create)"
  v "$V2" tpl2; NAME="update with a terminal open" CONNECTS=1 run; expect "node $V1"; say "$(term check)"; }
start_is() { echo "$1" | as tee "$HOMES/$LABUSER/lab-hang-start" > /dev/null; OLD=$(one) || die "$OLD"; }
kept() { local n; n=$(one) || die "$n"; if [ "$n" = "$NEWPID" ]; then say "SAME SERVER $n that the lost app started"; else say "WRONG SERVER: $n, the lost app started $NEWPID"; fi; }
journal() { local f="$HOMES/$LABUSER/.orca-remote"; say "journal: $(sudo cat "$f/.orcad-activation-transaction/transaction.json" 2>/dev/null | grep -o '"phase": *"[a-z-]*"' || echo none) lock: $(sudo test -d "$f/.orcad-activation-transaction/.install-lock" && echo held || echo free) record: $(sudo grep -oE '"(active|rolledBackFrom)": *"[^"]*"' "$f/orcad-active.json" | tr '\n' ' ')"; }
# True on the host once the record names this build and no update is unfinished. "active" holds the build's content version, never the app's.
on() { local f="$HOMES/$LABUSER/.orca-remote" i=1 c; [ "$1" = "$V2" ] && i=2; [ "$1" = "$V3" ] && i=3; c=$(find "$LAB/tpl$i" -maxdepth 3 -name .version -exec cat {} + | sort -u | sed 's/[+]/[+]/g' | paste -sd'|' -)
  echo "sudo grep -qE '\"active\": *\"(${c:-none})\"|\"activeAppVersion\": *\"$1\"' $f/orcad-active.json && ! sudo test -e $f/.orcad-activation-transaction/transaction.json"; }
# What is on the host every 2 s, by the clock: servers, update phase, lock, count, and whether the server answers its port.
timeline() { local last='' now f="$HOMES/$LABUSER/.orca-remote"; while sleep 2; do
  now="servers: $(servers | awk '{v=$0; sub(/.*orcad-0/,"orcad-0",v); sub(/\/.*/,"",v); print $1, v}' | paste -sd, -) | phase: $(sudo cat "$f/.orcad-activation-transaction/transaction.json" 2>/dev/null | grep -o '"phase": *"[a-z-]*"' | cut -d'"' -f4) | lock: $(sudo test -d "$f/.orcad-activation-transaction/.install-lock" && echo held || echo free) | count: $(sudo grep -o '"count": *[0-9]*' "$f/orcad-failed-starts.json" 2>/dev/null | tr -dc 0-9)"
  [ "$now" = "$last" ] || echo "$(date -u +%T) $now"; last=$now; done; }
# Each server's own log, and the record an idle stop leaves behind.
logs() { say "-- $1"; (cd / && sudo find "$HOMES/$LABUSER" \( -name 'orcad.log*' -o -name orcad-idle-stop.json \) -type f 2>/dev/null) | while read -r f; do echo "== $f"; sudo tail -c 60000 "$f"; echo; done > "$LAB/server-logs-$2.txt"
  grep -E '^== |idle; stopping|idle exit waiting|idle stop|orcad_idle_stop|quietSince|stoppedAt' "$LAB/server-logs-$2.txt" | short | tail -40 | tee -a "$R"; }
fails() { say "failed starts: $(sudo cat "$HOMES/$LABUSER/.orca-remote/orcad-failed-starts.json" 2>/dev/null | tr -d '\n' | cut -c1-600 || true)"; journal; }
flow() { # flow <connect|restore> <seconds> <done when> <name>: the app's own path, with its own scheduled rechecks
  FLOW=$1 WATCH=$2 DONE=$3 NAME=$4 run; }
# A later version, with no terminal open: must update by itself. Nobody presses Recover or Update.
later() { say "-- a later version through $1, no terminal open"; journal; say "$(term close)"; mkdir -p "$LAB/none"; v "$V3" tpl3; export REL=none NOURL=1
  flow "$1" 400 "$(on "$V3")" "later version"; expect "node $V3"; journal; unset NOURL; }
failing() { # failing <flow> <count>: one update to the build that hangs, until the host is settled again
  local was; was=$(one) || die "$was"; say "-- failed start $2 through $1"
  say "began $(date -u +%T), server $was"; flow "$1" 1300 "$(on "$V1") && sudo grep -q '\"count\": *$2,' $HOMES/$LABUSER/.orca-remote/orcad-failed-starts.json" "failed start $2"; say "ended $(date -u +%T)"; expect "node $V1"; [ "$(one)" = "$was" ] && say "WRONG: the update was not tried"; fails; }
for part in "$@"; do say "######## $(uname) $part"
  export PROFILE="p-$part"; v "$V1" tpl1; SECOND=; MODE=hang; EVERY=45000
  case $part in
  bun-hang) prep_bun lab1; start_is "bun $V1"
    NAME="switch to the Bun build that hangs" CONNECTS=1 death "$OLD" /orcad\ --json; recover "node $V1" yes ;;
  node-hang) prep_node lab2; start_is "node $V2"
    NAME="update to the Node build that hangs" CONNECTS=1 FORCE=1 death "$OLD" bin/node; recover "node $V1" yes
    say "$(term close)"; NAME="no terminal open any more: what do the next connects do?" CONNECTS=4 run; expect "node $V1"; state ;;
  second-desktop) prep_node lab3; start_is "node $V2"; SECOND=1
    NAME="update to the Node build that hangs" CONNECTS=1 FORCE=1 death "$OLD" bin/node; recover "node $V1" yes ;;
  bun-quit) prep_bun lab4; start_is "bun $V1 5"; MODE=soon
    NAME="healthy switch to Bun" CONNECTS=1 death "$OLD" /orcad\ --json; recover "bun $V1" yes; kept; later connect ;;
  node-quit) prep_node lab5; start_is "node $V2 5"; MODE=soon
    NAME="healthy Node update" CONNECTS=1 FORCE=1 death "$OLD" bin/node; recover "node $V2" yes; kept; later "${LATERFLOW:-restore}" ;;
  bun-slow) prep_bun lab6; start_is "bun $V1 120"; MODE=soon
    NAME="Bun ready after 120 s" CONNECTS=1 death "$OLD" /orcad\ --json; recover "bun $V1" yes; kept ;;
  node-slow) prep_node lab7; start_is "node $V2 120"; MODE=soon
    NAME="Node ready after 120 s" CONNECTS=1 FORCE=1 death "$OLD" bin/node; recover "node $V2" yes; kept ;;
  node-slower) prep_node lab8; start_is "node $V2 215"; MODE=soon; EVERY=8000
    NAME="Node ready after 215 s, during recovery's own wait" CONNECTS=1 FORCE=1 death "$OLD" bin/node; recover "node $V2" yes; kept ;;
  two-fails) up lab9; export POLICY=''; timeline > "$LAB/timeline.txt" & TL=$!; exact "$TL"; trap 'kill "$TL" 2>/dev/null' EXIT
    flow connect 300 "$(on "$V1")" "first connect"; expect "node $V1"
    start_is "node $V2"; v "$V2" tpl2
    say "-- the app stays open 18 minutes after the failed start, with the event stream every open app keeps"
    HOLD=1080 failing connect 1; HELD=$(one); logs "after 18 minutes with the app open" open
    say "-- no app at all for 17.5 minutes, from $(date -u +%T)"; sleep 1050
    [ -z "$(pids)" ] && say "IDLE: no server at $(date -u +%T), $HELD was the last one" || say "WRONG: still running after 17.5 minutes without an app: $(pids)"; logs "after 17.5 minutes without an app" idle
    say "-- the next app call after that"; v "$V1" tpl1; flow restore 120 "sudo pgrep -u $LABUSER -f -- '--json --bind'" "next app call"; expect "node $V1"; fails; v "$V2" tpl2
    failing restore 2
    say "-- third launch: must leave the server alone"; WAS=$(one); flow restore 60 true "third launch"; flow connect 60 true "third launch, by hand"
    [ "$(one)" = "$WAS" ] && say "LEFT ALONE: server $WAS is the same process" || say "WRONG: the server was replaced"; expect "node $V1"; fails
    say "-- Update pressed"; NAME="Update pressed" CONNECTS=1 PRESS=1 run; fails; flow connect 600 "$(on "$V1") && sudo grep -q '\"count\": *3,' $HOMES/$LABUSER/.orca-remote/orcad-failed-starts.json" "after Update pressed"; expect "node $V1"; fails
    say "-- a newer build"; v "$V3" tpl3; flow restore 400 "$(on "$V3")" "newer build"; expect "node $V3"; fails
    logs "at the end" end; kill "$TL"; wait "$TL" 2>/dev/null; say "-- the host, by the clock (UTC)"; tee -a "$R" < "$LAB/timeline.txt" ;;
  plain) up lab10; export POLICY=''; flow connect 300 "$(on "$V1")" "first connect"; expect "node $V1"
    v "$V2" tpl2; flow restore 400 "$(on "$V2")" "plain update"; expect "node $V2"; fails ;;
  *) die "no part $part" ;;
  esac
  for p in $(pids); do exact "$p"; sudo kill -9 "$p"; done; unset PROFILE POLICY
done
say CHECKS_DONE; ! grep -qE 'ABORTED|WRONG|VITEST FAILED|TERMINAL LOST|GAVE UP|NOT DONE' "$R"
