#!/bin/bash
# LAB ONLY, on a disposable CI Mac. Needs $LAB/{main,pr}/Orca.app. Rule: lab/signed/RULE.md, part A.
set -uo pipefail; [ -n "${GITHUB_ACTIONS:-}" ] || exit 9; H=$(cd "$(dirname "$0")" && pwd); cd "$LAB"; R=$LAB/report.txt; say() { echo "$@" | tee -a "$R"; }
say "$(sw_vers -productVersion) $(uname -m)"
for b in main pr; do A=$LAB/$b/Orca.app
  say "== $b $(defaults read "$A/Contents/Info" CFBundleShortVersionString)"
  codesign --verify --deep --strict "$A" && say "$b deep verify ok" || say "$b DEEP VERIFY FAILED"
  say "$b $(spctl -a -vv -t exec "$A" 2>&1 | tr '\n' ' ')"; say "$b $(xcrun stapler validate "$A" 2>&1 | tail -1)"
  codesign -d -r- "$A" 2>/dev/null > "$b.req"; codesign -d --entitlements - --xml "$A" 2>/dev/null > "$b.ent"; python3 -I "$H/facts.py" "$A" | sort > "$b.facts"
  say "$b signed files $(wc -l < "$b.facts"), not ok: $(grep -vc 'verify=ok' "$b.facts")"
done
cmp main.req pr.req && say "designated requirement same"; cmp main.ent pr.ent && say "app entitlements same"
say "-- difference in signed files"; diff main.facts pr.facts | grep '^[<>]' | tee -a "$R"
python3 -I - "$LAB/pr/Orca.app" <<'P' | tee -a "$R"
import plistlib,sys;d=plistlib.load(open(sys.argv[1]+'/Contents/Info.plist','rb'));print('pr id',d['CFBundleIdentifier'],'usage texts',sorted(k for k in d if k.endswith('UsageDescription')))
P
for b in main pr; do python3 -I -c "import plistlib,sys,json;d=plistlib.load(open(sys.argv[1],'rb'));[d.pop(k,0) for k in ('CFBundleVersion','CFBundleShortVersionString')];print(json.dumps(d,sort_keys=True,default=str))" "$b/Orca.app/Contents/Info.plist" > "$b.plist"; done
cmp main.plist pr.plist && say "Info.plist same apart from version" || diff <(tr ',' '\n' < main.plist) <(tr ',' '\n' < pr.plist) | tee -a "$R"

for a in arm64 x64; do T=$LAB/pr/Orca.app/Contents/Resources/orcad-template/targets/darwin-$a/bin/orca-process-query
  [ "$(shasum -a 256 "$T" | cut -d' ' -f1)" = "$(cat "$T.sha256")" ] && say "checksum file names the signed helper: $a" || say "CHECKSUM FILE WRONG: $a"; done
if [ -d "$LAB/readers" ]; then # The shared reader code inside the signed Mac app: main against the PR.
  bash "$H/broken.sh" "$LAB/broken"
  for side in before final; do [ $side = before ] && A=$LAB/main/Orca.app || A=$LAB/pr/Orca.app
    d=$LAB/app-reader-$side; mkdir -p "$d/node_modules"; ln -s "$A/Contents/Resources/app.asar.unpacked/node_modules/node-pty" "$d/node_modules/node-pty"; ls "$d/node_modules/node-pty" >/dev/null || say "NO node-pty in $side"; cp "$LAB/readers/$side.cjs" "$d/r.cjs"
    for c in ok stalls exits killed hangs garbage crashes; do if [ $c = ok ]; then unset ORCA_DARWIN_PROCESS_QUERY_BIN SHORT; else export ORCA_DARWIN_PROCESS_QUERY_BIN=$LAB/broken/$c SHORT=1; fi
      SIDE=$side RT=app ELECTRON_RUN_AS_NODE=1 "$A/Contents/MacOS/Orca" "$d/r.cjs" $c 2>&1 | tail -2 >> "$R"; done; unset ORCA_DARWIN_PROCESS_QUERY_BIN SHORT
  done
fi
sudo launchctl enable system/com.openssh.sshd; sudo launchctl bootstrap system /System/Library/LaunchDaemons/ssh.plist 2>&1 || true; sudo systemsetup -setremotelogin on 2>&1 | head -2 || true
[ -f key ] || ssh-keygen -q -t ed25519 -N '' -f "$LAB/key"
sudo mkdir -p /usr/local/lab; sudo cp "$(command -v node)" /usr/local/lab/node; sudo cp "$H/host.mjs" "$LAB/params.cjs" /usr/local/lab/; sudo chmod -R a+rX /usr/local/lab
up() { U=$1; local id=$((600 + $(dscl . -list /Users | wc -l))) d=/Users/$1
  for kv in "" "UserShell /bin/zsh" "UniqueID $id" "PrimaryGroupID 20" "NFSHomeDirectory $d"; do sudo dscl . -create "$d" $kv; done; sudo dscl . -passwd "$d" "$(uuidgen)"
  sudo dseditgroup -o edit -a "$U" -t user com.apple.access_ssh 2>/dev/null; sudo mkdir -p "$d/.ssh" "$d/.local/bin"; sudo cp key.pub "$d/.ssh/authorized_keys"
  { echo '#!/usr/local/lab/node'; tail -n +2 "$H/kiro-cli"; } | sudo tee "$d/.local/bin/kiro-cli" >/dev/null; echo 'export PATH=$HOME/.local/bin:$PATH' | sudo tee "$d/.zshenv" "$d/.zprofile" >/dev/null
  echo 3 | sudo tee "$d/turn-seconds" >/dev/null; sudo chown -R "$U:staff" "$d"; sudo chmod 755 "$d/.local/bin/kiro-cli"; sudo chmod 700 "$d/.ssh" "$d"
  for _ in $(seq 60); do ssh -i "$LAB/key" -o StrictHostKeyChecking=no -o IdentitiesOnly=yes -o BatchMode=yes "$U@127.0.0.1" true 2>ssh.err && return; sleep .5; done; say "user $U cannot log in: $(tail -2 ssh.err)"; }
if [ -n "${LOSS:-}" ]; then # A file of the installed package goes missing: <app> <file>
  for c in "main orca-provider-exec" "pr orca-process-query"; do set -- $c; b=$1 f=$2; u=loss$b; say "== $b loses $f"; up "$u"
    mv "$HOME/Library/Application Support/orca" "$LAB/profile-before-$b" 2>/dev/null; id=
    for n in install 1 2 3; do
      AGAIN=$id node "$H/app.mjs" "$LAB/$b/Orca.app" "$u" "$LAB/key" > "app-$b-$n.txt" 2>&1; P=$(sed -n 's/^app pid //p' "app-$b-$n.txt"); [[ "$P" =~ ^[1-9][0-9]+$ ]] || { say "no app"; exit 1; }
      id=$(sed -n 's/^target //p' "app-$b-$n.txt"); sleep 90 # time for a repair in the background
      say "$b connect $n: $f there: $(sudo find "/Users/$u/.orca-remote" -name "$f" | wc -l), servers running: $(sudo pgrep -u "$u" -f 'orcad.js --json' | wc -l), $(grep -oE '"state":"[a-z]+"|CONNECT FAILED.*' "app-$b-$n.txt" | head -1), $(sudo cat /Users/$u/.orca-remote/orcad-0*/orcad.log | grep -c 'incomplete or altered') refusals in the log"
      kill -9 "$P"; sudo pkill -9 -u "$u"; sleep 3; [ $n = install ] && sudo find "/Users/$u/.orca-remote" -name "$f" -delete
    done
  done; say SIGNED_DONE; exit 0
fi
for b in main pr; do
  say "== SSH install with $b"; up "lab$b"; since=$(date '+%Y-%m-%d %H:%M:%S')
  mv "$HOME/Library/Application Support/orca" "$LAB/profile-before-$b" 2>/dev/null
  node "$H/app.mjs" "$LAB/$b/Orca.app" "lab$b" "$LAB/key" 2>&1 | tee "app-$b.txt" | tee -a "$R"; P=$(sed -n 's/^app pid //p' "app-$b.txt"); [[ "$P" =~ ^[1-9][0-9]+$ ]] || { say "no app"; exit 1; }
  sudo -u "lab$b" -H env -i HOME="/Users/lab$b" USER="lab$b" PATH=/usr/bin:/bin /usr/local/lab/node /usr/local/lab/host.mjs 2>&1 | tail -20 | tee -a "$R"
  sudo find "/Users/lab$b/.orca-remote" -name orca-process-query -exec ls -l {} \; -exec codesign --verify --strict -v {} \; 2>&1 | tee -a "$R"
  if [ $b = pr ]; then # The SSH connection is cut under the running server, then the server is killed.
    ours() { sudo ps -axww -U labpr -o pid=,ppid=,args= | grep '/bin/orca-process-query' | grep -v grep; }; live() { sudo ps -axww -U labpr -o pid=,args= | grep -c '[o]rcad.js --json'; }
    say "before the cut: servers $(live), helpers $(ours | wc -l)"; kill -9 "$P"; sudo pkill -9 -u labpr -x sshd-session; sudo pkill -9 -u labpr -x sshd; sleep 30
    say "30 s after the cut: servers $(live), helpers $(ours | wc -l), without a parent $(ours | awk '$2==1' | wc -l)"
    S=$(sudo ps -axww -U labpr -o pid=,args= | awk '/[o]rcad.js --json/{print $1; exit}'); [[ "$S" =~ ^[1-9][0-9]+$ ]] && sudo kill -9 "$S"; D=$(ours | awk -v s="$S" '$2==s||$2==1' | wc -l)
    for w in 2 8 20; do sleep $w; say "server killed, $w s more: its helpers $(ours | awk -v s="$S" '$2==s||$2==1' | wc -l)"; done
    say "-- the helper is deleted on the host, the server stopped, the app started again"
    kill -9 "$P"; sudo pkill -9 -u labpr; sleep 3; sudo find /Users/labpr/.orca-remote -name orca-process-query -delete; say "helpers left: $(sudo find /Users/labpr/.orca-remote -name orca-process-query | wc -l)"
    AGAIN=$(sed -n 's/^target //p' app-pr.txt) node "$H/app.mjs" "$LAB/pr/Orca.app" labpr "$LAB/key" 2>&1 | tee app-again.txt | tee -a "$R"; P=$(sed -n 's/^app pid //p' app-again.txt); [[ "$P" =~ ^[1-9][0-9]+$ ]] || exit 1
    say "helpers now: $(sudo find /Users/labpr/.orca-remote -name orca-process-query | wc -l)"
    sudo -u labpr -H env -i HOME=/Users/labpr USER=labpr PATH=/usr/bin:/bin /usr/local/lab/node /usr/local/lab/host.mjs 2>&1 | tail -20 | sed 's/^HOST/HOST-AGAIN/' | tee -a "$R"
  fi
  sudo log show --start "$since" --style compact --predicate 'subsystem == "com.apple.TCC"' > "tcc-$b.txt" 2>/dev/null
  say "$b privacy log: $(wc -l < "tcc-$b.txt") lines, prompts: $(grep -ciE 'PROMPTING' "tcc-$b.txt"), naming the helper: $(grep -c 'orca-process-query' "tcc-$b.txt")"
  say "$b asked the user: $(grep -c AUTHREQ_PROMPTING "tcc-$b.txt") $(grep AUTHREQ_PROMPTING "tcc-$b.txt" | grep -oE 'kTCCService[A-Za-z]+' | sort | uniq -c | tr '\n' ' ')"; say "$b services asked about: $(grep -oE 'kTCCService[A-Za-z]+' "tcc-$b.txt" | sort -u | tr '\n' ' ')"
  kill -9 "$P"; sudo pkill -9 -u "lab$b"; sleep 3
done
say SIGNED_DONE
