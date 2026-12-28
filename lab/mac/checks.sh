#!/bin/bash
# SCRATCH: installs over this Mac's real sshd into throwaway users. Runs only on a disposable CI machine.
# Needs $LAB/{tpl1,tpl2,rel1,rel2}, V1, V2. usage: checks.sh <part>
set -u; [ -n "${GITHUB_ACTIONS:-}" ] || exit 9; cd "$(git rev-parse --show-toplevel)"; H=$PWD/lab/mac
export LAB ORCA_BACKGROUND_LAUNCH=1 ORCA_TELEMETRY_DISABLED=1 DO_NOT_TRACK=1
W=src/main/managed-server/zz-lab.test.ts; R=$LAB/report.txt; touch "$R" "$LAB/log2.txt"
BG=src/main/managed-server/lifecycle/orcad-bun-background-install.ts SUP=src/main/managed-server/host-state/bun-server-host-support.ts
pol() { echo "{\"revision\":${1:-5},\"helpers\":{\"mac-server\":{\"killSwitch\":${2:-false},\"rolloutPercent\":0}}}"; }
say() { echo "$@" | tee -a "$R"; }
ON=$(pol); MAJOR=$(sw_vers -productVersion | cut -d. -f1)
[ -f "$LAB/key" ] || ssh-keygen -q -t ed25519 -N '' -f "$LAB/key"
sudo mkdir -p /usr/local/lab; sudo cp "$(command -v node)" /usr/local/lab/node; sudo cp "$H/term.mjs" "$H/kiro-cli" /usr/local/lab/; sudo chmod -R a+rX /usr/local/lab
as() { sudo -u "$LABUSER" -H env -i HOME="/Users/$LABUSER" USER="$LABUSER" PATH=/usr/local/lab:/usr/bin:/bin:/usr/sbin:/sbin "$@"; }
up() { # up <user>
  export LABUSER=$1; local id=$((600 + $(dscl . -list /Users | wc -l)))
  sudo dscl . -create "/Users/$LABUSER"; sudo dscl . -create "/Users/$LABUSER" UserShell /bin/zsh; sudo dscl . -create "/Users/$LABUSER" UniqueID $id
  sudo dscl . -create "/Users/$LABUSER" PrimaryGroupID 20; sudo dscl . -create "/Users/$LABUSER" NFSHomeDirectory "/Users/$LABUSER"; sudo dscl . -passwd "/Users/$LABUSER" "$(uuidgen)"
  sudo dseditgroup -o edit -a "$LABUSER" -t user com.apple.access_ssh 2>/dev/null
  sudo mkdir -p "/Users/$LABUSER/.ssh" "/Users/$LABUSER/.local/bin"; sudo cp "$LAB/key.pub" "/Users/$LABUSER/.ssh/authorized_keys"
  { echo '#!/usr/local/lab/node'; tail -n +2 "$H/kiro-cli"; } | sudo tee "/Users/$LABUSER/.local/bin/kiro-cli" >/dev/null; echo 'export PATH=$HOME/.local/bin:$PATH' | sudo tee "/Users/$LABUSER/.zshenv" "/Users/$LABUSER/.zprofile" >/dev/null
  echo 20 | sudo tee "/Users/$LABUSER/turn-seconds" >/dev/null; sudo chown -R "$LABUSER:staff" "/Users/$LABUSER"; sudo chmod 755 "/Users/$LABUSER/.local/bin/kiro-cli"; sudo chmod 700 "/Users/$LABUSER/.ssh" "/Users/$LABUSER"
  for _ in $(seq 60); do ssh -i "$LAB/key" -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o IdentitiesOnly=yes -o BatchMode=yes "$LABUSER@127.0.0.1" true 2>"$LAB/ssh.err" && return; sleep .5; done; say "user $LABUSER cannot log in: $(tail -2 "$LAB/ssh.err")"
}
down() { sudo pkill -9 -u "$LABUSER"; sleep 2; sudo rm -rf "/Users/$LABUSER/.orca-remote" "/Users/$LABUSER/.orca"; }
state() { sudo -u "$LABUSER" -H bash -c 'cd ~; for s in $(ls -d .orca-remote/orcad-0* 2>/dev/null); do echo "  slot $s $(du -sm $s | cut -f1)MB $([ -x $s/orcad ] && echo bun || echo node)"; done
  ps -axww -u $(id -u) -o pid=,etime=,args= | grep -E -- "--json --bind|daemon-entry" | grep -vE "grep|/bin/(ba|z)?sh" | sed -E "s#/Users/[a-z0-9]+/##g" | cut -c1-170 | sed "s/^/  /"
  grep -o "\"crashes\":.*" .orca-remote/orcad-runtime-fallback.json 2>/dev/null | cut -c1-300 | sed "s/^/  /"' 2>&1 | tee -a "$R"; }
mkdir -p "$LAB/b"; cat > "$LAB/b/term" <<'T'
#!/bin/bash
a=$1; [ "$a" = auto ] && { a=check; [ "$STEP" = 1 ] && a=create; }
echo "terminal $a: $(sudo -u "$LABUSER" -H env -i HOME="/Users/$LABUSER" USER="$LABUSER" PATH=/usr/bin:/bin /usr/local/lab/node /usr/local/lab/term.mjs "$a" 2>&1 | tail -1)"
T
chmod 755 "$LAB/b/term"; export PATH="$LAB/b:$PATH"
start() { cp "$H/zz-lab.test.ts.txt" $W; grep -q bunBackgroundWork $BG || echo 'export const bunBackgroundWork = () => running.size' >> $BG; }
run() { # NAME=.. PROFILE=.. run
  start; local s; s=$(wc -l < "$LAB/log2.txt")
  env -u SSH_AUTH_SOCK ${KILLAFTER:+perl -e 'my $s=shift; my $p=fork; if(!$p){setpgrp; exec @ARGV} my $l=$ENV{LAB}."/log2.txt"; for (1..150) { last if `bash -c server` =~ /\d/; sleep 2 } sleep $s; kill -9, $p; waitpid $p,0; exit 0' "$KILLAFTER"} node config/scripts/test-runtime/execution-policy/run-vitest.mjs run --config config/vitest.config.ts $W --maxWorkers=1 > "$LAB/vitest.txt" 2>&1 || { say "VITEST FAILED"; tail -40 "$LAB/vitest.txt" | tee -a "$R"; }
  tail -n +$((s+1)) "$LAB/log2.txt" | grep -v "host key store" | cut -c1-420 | tee -a "$R"; rm -f $W; git checkout -q -- $BG
}
v1() { export APPV=$V1 TPL=tpl1 REL=rel1; }; v2() { export APPV=$V2 TPL=tpl2 REL=rel2; }
expect() { # expect <bun|node> <version>
  local got; got=$(as /usr/local/lab/node /usr/local/lab/term.mjs running 2>&1 | tail -1)
  if [ "$got" = "$1 $2" ]; then say "RUNNING $got, as expected"; else say "WRONG SERVER: $got, expected $1 $2"; fi
}
server() { sudo pgrep -u "$LABUSER" -x orcad | while read -r p; do ps -p "$p" -o args= | grep -q -- '--json --bind' && echo "$p"; done; }
export -f server
server_node() { local p; p=$(as /usr/local/lab/node -p 'JSON.parse(require("fs").readFileSync(process.env.HOME+"/.orca/orca-runtime.json")).pid'); sudo ps -ww -p "$p" -o args= | grep -q 'bin/node .*--json' && echo "$p"; }
v1
case "$1" in
basic)
  up a1
  NAME="1 no policy entry, opted in: nothing happens" PROFILE=pA CONNECTS=2 run; expect node "$V1"; state
  NAME="2 install and switch" PROFILE=pA POLICY=$ON CONNECTS=3 BETWEEN='term auto' run; expect bun "$V1"; say "$(term check)"; state
  as ls -l@ .orca-remote 2>/dev/null | head -5; sudo xattr -r "/Users/$LABUSER/.orca-remote" 2>/dev/null | head -3 | tee -a "$R"; say "(end of xattrs)"
  NAME="2b facts it reports" PROFILE=pA POLICY=$ON CONNECTS=1 run
  NAME="3 second desktop" PROFILE=pB POLICY=$ON CONNECTS=2 BETWEEN='term check' run; expect bun "$V1"; say "$(term check)"
  NAME="4 opt-out" PROFILE=pA POLICY=$ON OPTOUT=1 CONNECTS=2 run; expect node "$V1"; say "$(term check)"; state
  NAME="5 opted in again" PROFILE=pA POLICY=$ON CONNECTS=2 run; expect node "$V1"; say "$(term check)"; state
  down; up a2
  NAME="6a install and switch" PROFILE=pK POLICY=$ON CONNECTS=3 BETWEEN='term auto' run; say "$(term check)"
  NAME="6 switched off for everyone" PROFILE=pK POLICY="$(pol 6 true)" CONNECTS=1 run; expect node "$V1"; say "$(term check)"; state
  down; up a3
  NAME="7a install and switch" PROFILE=pM POLICY=$ON CONNECTS=3 BETWEEN='term auto' run
  sed -i '' -E "s/(\[|, )$MAJOR(\]|,)/\1999\2/" $SUP; git diff --stat -- $SUP | tee -a "$R"
  NAME="7 this macOS is no longer on the tested list" PROFILE=pM POLICY=$ON CONNECTS=2 run; expect node "$V1"; say "$(term check)"; state
  down; up a4
  NAME="7b untested macOS, fresh host" PROFILE=pN POLICY=$ON CONNECTS=2 run; expect node "$V1"; state; git checkout -q -- $SUP; down ;;
faults)
  up f1
  NAME="9a install and switch" PROFILE=pC POLICY=$ON CONNECTS=3 BETWEEN='term auto' run; expect bun "$V1"; say "$(term check)"; state
  NAME="9 server crashes repeatedly" PROFILE=pC POLICY=$ON PAUSE=6000 CONNECTS=6 BETWEEN='sudo pkill -SEGV -u $LABUSER -x orcad; echo killed $?' run; expect node "$V1"; say "$(term check)"; state
  NAME="10 next launch after the crashes" PROFILE=pC POLICY=$ON CONNECTS=2 run; expect node "$V1"; say "$(term check)"; state; down
  up f2
  NAME="11a install and switch" PROFILE=pH POLICY=$ON CONNECTS=3 BETWEEN='term auto' run
  say "waiting until the server is old enough to count as stuck"; sleep 185
  for p in $(server); do say "hanging $p"; sudo kill -USR2 "$p"; done; sleep 2
  NAME="11 running server stops answering" PROFILE=pH POLICY=$ON CONNECTS=1 run; expect node "$V1"; say "$(term check)"; state; down
  up f3
  NAME="17 damaged download" PROFILE=pD POLICY=$ON CORRUPT=1 CONNECTS=2 run; expect node "$V1"; state
  NAME="17b release without the file" PROFILE=pD POLICY=$ON REL=none CONNECTS=1 run; expect node "$V1"; state
  NAME="18 good download" PROFILE=pD POLICY=$ON CONNECTS=2 run; expect bun "$V1"; state; down
  hdiutil create -size 2g -fs APFS -volname lowdisk "$LAB/low.dmg" >/dev/null && hdiutil attach "$LAB/low.dmg" -mountpoint /Volumes/lowdisk -owners on -nobrowse >/dev/null
  up f4; sudo mkdir -p /Volumes/lowdisk/r; sudo chown "$LABUSER" /Volumes/lowdisk/r; sudo -u "$LABUSER" ln -s /Volumes/lowdisk/r "/Users/$LABUSER/.orca-remote"
  NAME="19 low disk" PROFILE=pL POLICY=$ON CONNECTS=2 run; expect node "$V1"; df -k /Volumes/lowdisk | tail -1 | tee -a "$R"; state; down ;;
frozen-node)
  up n1; sudo cp "$H/freeze-node.mjs" /usr/local/lab/
  NAME="30a Node server with a terminal" PROFILE=pF CONNECTS=2 BETWEEN='term auto' run; expect node "$V1"; say "$(term check)"
  P1=$(server_node); [[ "$P1" =~ ^[1-9][0-9]+$ ]] || { say "WRONG SERVER: no single Node server to freeze: '$P1'"; exit 1; }
  say "Node server $P1"; say "waiting as long as for Bun"; sleep 185
  say "$(sudo /usr/local/lab/node /usr/local/lab/freeze-node.mjs "$P1" 2>&1 | tail -1)"; sleep 3
  NAME="30 frozen Node server, connect three times" PROFILE=pF CONNECTS=3 PAUSE=60000 run
  if sudo kill -0 "$P1" 2>/dev/null; then say "THE FROZEN NODE SERVER $P1 IS STILL THERE"; else say "the frozen Node server is gone"; fi; state; down ;;
hang)
  up h1
  NAME="12a Node with a terminal, Bun installed beside it" PROFILE=pS POLICY=$ON CONNECTS=1 run; say "$(term create)"; NAME="12b Bun installed, not switched to yet" PROFILE=pS POLICY=$ON CONNECTS=1 run; expect node "$V1"
  as touch "/Users/$LABUSER/lab-hang-start"
  NAME="12 new Bun build hangs at start" PROFILE=pS POLICY=$ON CONNECTS=1 run; expect node "$V1"; say "$(term check)"; state; down
  up h2
  NAME="13a Node with a terminal, Bun installed beside it" PROFILE=pQ POLICY=$ON CONNECTS=1 run; say "$(term create)"; NAME="13c Bun installed, not switched to yet" PROFILE=pQ POLICY=$ON CONNECTS=1 run; expect node "$V1"
  as touch "/Users/$LABUSER/lab-hang-start"
  # Counted from when the hanging server is there: an Intel runner needs over 45 s just to reach that point.
  KILLAFTER=15 NAME="13 app killed during that hang" PROFILE=pQ POLICY=$ON CONNECTS=1 run; if [ -n "$(server)" ]; then say "a hanging Bun server was there when the app was killed"; else say "WRONG SERVER: no Bun server was starting when the app was killed"; fi; state
  say "app killed, next launch at $(date +%T)"; NAME="13b next launch, connecting every 45 s as the app does" PROFILE=pQ POLICY=$ON CONNECTS=36 PAUSE=45000 UNTILSERVED=1 run; say "ended at $(date +%T)"; expect node "$V1"; say "$(term check)"; state; down ;;
update)
  up u1
  NAME="21 older version on Bun with a terminal open" PROFILE=pT POLICY=$ON CONNECTS=3 BETWEEN='term auto' run; expect bun "$V1"; state
  v2; NAME="22 update with a terminal open" PROFILE=pT POLICY=$ON CONNECTS=3 run; expect bun "$V1"; say "$(term check)"; state
  NAME="23 next launch after the update" PROFILE=pT POLICY=$ON CONNECTS=2 run; expect bun "$V1"; say "$(term check)"; state; down; v1
  up u2
  NAME="24a older version on Bun" PROFILE=pU POLICY=$ON CONNECTS=3 run; expect bun "$V1"; state
  v2; NAME="24 update" PROFILE=pU POLICY=$ON CONNECTS=3 run; expect bun "$V2"; state; down; v1 ;;
chat)
  for srv in node bun; do up "c$srv"; P=''; [ $srv = bun ] && P=$ON
    # A long turn, so that it still runs when the switch is due even on a slow machine.
    echo 60 | sudo tee "/Users/$LABUSER/turn-seconds" >/dev/null
    NAME="16 chat during the switch, $srv server" PROFILE=p-$srv POLICY=$P CONNECTS=3 CHAT=1 CHATAT=1 BETWEEN='term auto' run; expect node "$V1"
    for _ in $(seq 90); do sudo grep -q 'TURN complete 60' "/Users/$LABUSER/kiro.log" && break; sleep 1; done
    echo 5 | sudo tee "/Users/$LABUSER/turn-seconds" >/dev/null
    NAME="16b after the turn: connect again, then another message, $srv" PROFILE=p-$srv POLICY=$P CONNECTS=2 CHAT=2 CHATAT=1 run; expect $srv "$V1"; say "$(term check)"
    sudo cat "/Users/$LABUSER/kiro.log" 2>&1 | tail -20 | tee -a "$R"
    if sudo grep -q 'TURN complete 60' "/Users/$LABUSER/kiro.log" && sudo grep -q 'TURN complete 5$' "/Users/$LABUSER/kiro.log" && ! sudo grep -q CUT "/Users/$LABUSER/kiro.log"; then say "BOTH TURNS COMPLETE"; else say "CHAT FAILED"; fi
    state; down; done ;;
esac
say CHECKS_DONE
