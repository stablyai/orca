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
as() { sudo -u "$DEV" -H env -i HOME="/Users/$DEV" USER="$DEV" PATH=/usr/local/lab:/usr/bin:/bin:/usr/sbin:/sbin "$@"; }
up() { # up <user>
  export DEV=$1; local id=$((600 + $(dscl . -list /Users | wc -l)))
  sudo dscl . -create "/Users/$DEV"; sudo dscl . -create "/Users/$DEV" UserShell /bin/zsh; sudo dscl . -create "/Users/$DEV" UniqueID $id
  sudo dscl . -create "/Users/$DEV" PrimaryGroupID 20; sudo dscl . -create "/Users/$DEV" NFSHomeDirectory "/Users/$DEV"; sudo dscl . -passwd "/Users/$DEV" "$(uuidgen)"
  sudo dseditgroup -o edit -a "$DEV" -t user com.apple.access_ssh 2>/dev/null
  sudo mkdir -p "/Users/$DEV/.ssh" "/Users/$DEV/.local/bin"; sudo cp "$LAB/key.pub" "/Users/$DEV/.ssh/authorized_keys"
  { echo '#!/usr/local/lab/node'; tail -n +2 "$H/kiro-cli"; } | sudo tee "/Users/$DEV/.local/bin/kiro-cli" >/dev/null; echo 'export PATH=$HOME/.local/bin:$PATH' | sudo tee "/Users/$DEV/.zshenv" "/Users/$DEV/.zprofile" >/dev/null
  echo 20 | sudo tee "/Users/$DEV/turn-seconds" >/dev/null; sudo chown -R "$DEV:staff" "/Users/$DEV"; sudo chmod 755 "/Users/$DEV/.local/bin/kiro-cli"; sudo chmod 700 "/Users/$DEV/.ssh" "/Users/$DEV"
  for _ in $(seq 60); do ssh -i "$LAB/key" -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o IdentitiesOnly=yes -o BatchMode=yes "$DEV@127.0.0.1" true 2>"$LAB/ssh.err" && return; sleep .5; done; say "user $DEV cannot log in: $(tail -2 "$LAB/ssh.err")"
}
down() { sudo pkill -9 -u "$DEV"; sleep 2; sudo rm -rf "/Users/$DEV/.orca-remote" "/Users/$DEV/.orca"; }
state() { sudo -u "$DEV" -H bash -c 'cd ~; for s in $(ls -d .orca-remote/orcad-0* 2>/dev/null); do echo "  slot $s $(du -sm $s | cut -f1)MB $([ -x $s/orcad ] && echo bun || echo node)"; done
  ps -axww -u $(id -u) -o pid=,etime=,args= | grep -E -- "--json --bind|daemon-entry" | grep -vE "grep|/bin/(ba|z)?sh" | sed -E "s#/Users/[a-z0-9]+/##g" | cut -c1-170 | sed "s/^/  /"
  grep -o "\"crashes\":.*" .orca-remote/orcad-runtime-fallback.json 2>/dev/null | cut -c1-300 | sed "s/^/  /"' 2>&1 | tee -a "$R"; }
mkdir -p "$LAB/b"; cat > "$LAB/b/term" <<'T'
#!/bin/bash
a=$1; [ "$a" = auto ] && { a=check; [ "$STEP" = 1 ] && a=create; }
echo "terminal $a: $(sudo -u "$DEV" -H env -i HOME="/Users/$DEV" USER="$DEV" PATH=/usr/bin:/bin /usr/local/lab/node /usr/local/lab/term.mjs "$a" 2>&1 | tail -1)"
T
chmod 755 "$LAB/b/term"; export PATH="$LAB/b:$PATH"
start() { cp "$H/zz-lab.test.ts.txt" $W; grep -q bunBackgroundWork $BG || echo 'export const bunBackgroundWork = () => running.size' >> $BG; }
run() { # NAME=.. PROFILE=.. run
  start; local s; s=$(wc -l < "$LAB/log2.txt")
  env -u SSH_AUTH_SOCK ${KILLAFTER:+perl -e 'my $s=shift; my $p=fork; if(!$p){setpgrp; exec @ARGV} my $l=$ENV{LAB}."/log2.txt"; sleep $s; kill -9, $p; waitpid $p,0; exit 0' "$KILLAFTER"} node config/scripts/test-runtime/execution-policy/run-vitest.mjs run --config config/vitest.config.ts $W --maxWorkers=1 > "$LAB/vitest.txt" 2>&1 || { say "VITEST FAILED"; tail -40 "$LAB/vitest.txt" | tee -a "$R"; }
  tail -n +$((s+1)) "$LAB/log2.txt" | grep -v "host key store" | cut -c1-420 | tee -a "$R"; rm -f $W; git checkout -q -- $BG
}
v1() { export APPV=$V1 TPL=tpl1 REL=rel1; }; v2() { export APPV=$V2 TPL=tpl2 REL=rel2; }
server() { sudo pgrep -u "$DEV" -x orcad | while read -r p; do ps -p "$p" -o args= | grep -q -- '--json --bind' && echo "$p"; done; }
export -f server
v1
case "$1" in
basic)
  up a1
  NAME="1 no policy entry, opted in: nothing happens" PROFILE=pA CONNECTS=2 run; state
  NAME="2 install and switch" PROFILE=pA POLICY=$ON CONNECTS=3 BETWEEN='term auto' run; say "$(term check)"; state
  as ls -l@ .orca-remote 2>/dev/null | head -5; sudo xattr -r "/Users/$DEV/.orca-remote" 2>/dev/null | head -3 | tee -a "$R"; say "(end of xattrs)"
  NAME="2b facts it reports" PROFILE=pA POLICY=$ON CONNECTS=1 run
  NAME="3 second desktop" PROFILE=pB POLICY=$ON CONNECTS=2 BETWEEN='term check' run; say "$(term check)"
  NAME="4 opt-out" PROFILE=pA POLICY=$ON OPTOUT=1 CONNECTS=2 run; say "$(term check)"; state
  NAME="5 opted in again" PROFILE=pA POLICY=$ON CONNECTS=2 run; say "$(term check)"; state
  down; up a2
  NAME="6a install and switch" PROFILE=pK POLICY=$ON CONNECTS=3 BETWEEN='term auto' run; say "$(term check)"
  NAME="6 switched off for everyone" PROFILE=pK POLICY="$(pol 6 true)" CONNECTS=1 run; say "$(term check)"; state
  down; up a3
  NAME="7a install and switch" PROFILE=pM POLICY=$ON CONNECTS=3 BETWEEN='term auto' run
  sed -i '' -E "s/(\[|, )$MAJOR(\]|,)/\1999\2/" $SUP; git diff --stat -- $SUP | tee -a "$R"
  NAME="7 this macOS is no longer on the tested list" PROFILE=pM POLICY=$ON CONNECTS=2 run; say "$(term check)"; state
  down; up a4
  NAME="7b untested macOS, fresh host" PROFILE=pN POLICY=$ON CONNECTS=2 run; state; git checkout -q -- $SUP; down ;;
faults)
  up f1
  NAME="9a install and switch" PROFILE=pC POLICY=$ON CONNECTS=3 BETWEEN='term auto' run; say "$(term check)"; state
  NAME="9 server crashes repeatedly" PROFILE=pC POLICY=$ON PAUSE=6000 CONNECTS=6 BETWEEN='sudo pkill -SEGV -u $DEV -x orcad; echo killed $?' run; say "$(term check)"; state
  NAME="10 next launch after the crashes" PROFILE=pC POLICY=$ON CONNECTS=2 run; say "$(term check)"; state; down
  up f2
  NAME="11a install and switch" PROFILE=pH POLICY=$ON CONNECTS=3 BETWEEN='term auto' run
  say "waiting until the server is old enough to count as stuck"; sleep 185
  for p in $(server); do say "hanging $p"; sudo kill -USR2 "$p"; done; sleep 2
  NAME="11 running server stops answering" PROFILE=pH POLICY=$ON CONNECTS=1 run; say "$(term check)"; state; down
  up f3
  NAME="17 damaged download" PROFILE=pD POLICY=$ON CORRUPT=1 CONNECTS=2 run; state
  NAME="17b release without the file" PROFILE=pD POLICY=$ON REL=none CONNECTS=1 run; state
  NAME="18 good download" PROFILE=pD POLICY=$ON CONNECTS=2 run; state; down
  hdiutil create -size 2g -fs APFS -volname lowdisk "$LAB/low.dmg" >/dev/null && hdiutil attach "$LAB/low.dmg" -mountpoint /Volumes/lowdisk -owners on -nobrowse >/dev/null
  up f4; sudo mkdir -p /Volumes/lowdisk/r; sudo chown "$DEV" /Volumes/lowdisk/r; sudo -u "$DEV" ln -s /Volumes/lowdisk/r "/Users/$DEV/.orca-remote"
  NAME="19 low disk" PROFILE=pL POLICY=$ON CONNECTS=2 run; df -k /Volumes/lowdisk | tail -1 | tee -a "$R"; state; down ;;
hang)
  up h1
  NAME="12a Node with a terminal, Bun installed beside it" PROFILE=pS POLICY=$ON CONNECTS=1 run; say "$(term create)"
  as touch "/Users/$DEV/lab-hang-start"
  NAME="12 new Bun build hangs at start" PROFILE=pS POLICY=$ON CONNECTS=1 run; say "$(term check)"; state; down
  up h2
  NAME="13a Node with a terminal, Bun installed beside it" PROFILE=pQ POLICY=$ON CONNECTS=1 run; say "$(term create)"
  as touch "/Users/$DEV/lab-hang-start"
  KILLAFTER=45 NAME="13 app killed during that hang" PROFILE=pQ POLICY=$ON CONNECTS=1 run; state
  NAME="13b next launch" PROFILE=pQ POLICY=$ON CONNECTS=2 run; say "$(term check)"; state; down ;;
update)
  up u1
  NAME="21 older version on Bun with a terminal open" PROFILE=pT POLICY=$ON CONNECTS=3 BETWEEN='term auto' run; state
  v2; NAME="22 update with a terminal open" PROFILE=pT POLICY=$ON CONNECTS=3 run; say "$(term check)"; state
  NAME="23 next launch after the update" PROFILE=pT POLICY=$ON CONNECTS=2 run; say "$(term check)"; state; down; v1
  up u2
  NAME="24a older version on Bun" PROFILE=pU POLICY=$ON CONNECTS=3 run; state
  v2; NAME="24 update" PROFILE=pU POLICY=$ON CONNECTS=3 run; state; down; v1
  for srv in node bun; do up "c$srv"; P=''; [ $srv = bun ] && P=$ON
    NAME="16 chat during the switch, $srv server" PROFILE=p-$srv POLICY=$P CONNECTS=3 CHAT=1 CHATAT=1 BETWEEN='term auto' run
    sleep 25; say "$(term check)"; sudo cat "/Users/$DEV/kiro.log" 2>&1 | tail -6 | tee -a "$R"; state; down; done ;;
esac
say CHECKS_DONE
