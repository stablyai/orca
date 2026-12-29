#!/bin/bash
# SCRATCH: permission and function checks of the published Mac daemon on a real Mac, beside a normal Orca install that it must not touch.
# NEW=<adhoc version> m4air.sh <facts|setup|run|sum|clean> [LAN host]. Put the signed helper and its .sha256 in $W/assets/good after setup. No sudo, no window, no prompt answered; everything is in one folder with its own HOME.
set -u; W=$HOME/orca-macd-check; REAL=$HOME; A=$W/r.noindex/app-${VER:-new}/Orca.app; LS=/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister
[ "$(id -un)" = m4air ] || exit 9; Z=orca-daemon-runtime-darwin-arm64.zst
RAW=https://raw.githubusercontent.com/stablyai/orca/nwparker/scratch-mac-325/lab/macd
key() { printf %s "$1" | shasum -a 256 | cut -c1-16; }
case $1 in
facts) # what must not change
  { echo "installed: $(defaults read /Applications/Orca.app/Contents/Info CFBundleShortVersionString) $(codesign -dvvv /Applications/Orca.app 2>&1 | grep -E '^CDHash')"
    echo "daemon of the install: $(launchctl list | grep "terminal.$(key "$REAL/Library/Application Support/orca")" | tr '\n\t' '; ')"
    echo "orca folder: $(ls -ld "$REAL/.orca" | awk '{print $1,$3}') host-settings $(find "$REAL/.orca/host-settings" -type f -exec stat -f '%m %z' {} + 2>/dev/null | shasum | cut -c1-12)"
    echo "links to com.stablyai.orca open: $(swift - <<<'import AppKit; print(NSWorkspace.shared.urlForApplication(withBundleIdentifier: "com.stablyai.orca")?.path ?? "none")' 2>/dev/null)"
    echo "launch agents: $(ls "$REAL/Library/LaunchAgents" 2>/dev/null | shasum | cut -c1-12)"; } ;;
setup) mkdir -p "$W/assets/good" "$W/home"; cd "$W" || exit 9; N=${NEW:?}
  for x in "old stablyai/orca 1.4.324" "new ${REPO:-stablyai/orca} $N"; do set -- $x; mkdir -p "$W/r.noindex/app-$1"
    curl -fsSL -o app.zip "https://github.com/$2/releases/download/v$3/Orca-$3-arm64-mac.zip" && ditto -x -k app.zip "$W/r.noindex/app-$1" && rm app.zip
    codesign --verify --deep --strict "$W/r.noindex/app-$1/Orca.app" && echo "app $1 ok"; done
  for f in proof.cjs probe.swift real-app.mjs profile.json; do curl -fsSL -o $f "$RAW/m4/$f"; done; swiftc -O -o probe probe.swift; ls -l "$W" ;;
labels) for n in "$REAL/Library/Application Support/orca" "$W/r.noindex/orca-proof-privacy-node-000000"; do echo "com.stablyai.orca.terminal.$(key "$n").v75  <- $n"; done ;;
run) cd "$W" || exit 9; H=${2:-}
  cat > extra.sh <<X
granted() { "$W/probe" | tr ',{' '\n\n' | grep -q "\"\$1\":\"granted\""; }
for d in Desktop Documents Downloads; do if granted SystemPolicyAllFiles || granted "SystemPolicy\${d}Folder"; then ls "$REAL/\$d" > /dev/null 2>"$W/e" && echo "\$d read" || echo "\$d refused: \$(tail -c 60 "$W/e")"; else echo "\$d not tried: not granted, so it could ask"; fi; done
[ -n "$H" ] && for p in 22; do printf 'lan: '; /usr/bin/nc -G 5 -w 3 $H \$p < /dev/null 2>&1 | head -c 12; echo " exit \$?"; done
X
  for p in ${PHASES:-privacy-node}; do
    J=orca-macd-check.$$.$p; rm -f "$p.json" "$p.log"
    # Its own launchd job, or macOS counts the app as part of the terminal this runs in.
    /usr/bin/python3 - "$J" "$A/Contents/MacOS/Orca" "$W" "$A" "$p" "$TMPDIR" "${NEW:?}" <<'PY'
import plistlib,sys
j,exe,w,a,p,t,new=sys.argv[1:]
plistlib.dump({'Label':j,'ProgramArguments':[exe,w+'/proof.cjs',a,p,w+'/'+p+'.json'],'RunAtLoad':True,'StandardOutPath':w+'/'+p+'.log','StandardErrorPath':w+'/'+p+'.log','EnvironmentVariables':{'HOME':w+'/home','USER':'m4air','LOGNAME':'m4air','SHELL':'/bin/sh','PATH':'/usr/bin:/bin:/usr/sbin:/sbin','TMPDIR':t,'LANG':'en_US.UTF-8','ELECTRON_RUN_AS_NODE':'1','ORCA_BACKGROUND_LAUNCH':'1','NEW':new,'PAIRS':'2','ORCA_PROOF_NO_SUDO':'1','ORCA_TELEMETRY_DISABLED':'1','DO_NOT_TRACK':'1','ORCA_DISABLE_MACOS_LOGIN_SHELL':'1','RUNNER_TEMP':w+'/r.noindex','ORCA_PROOF_ASSETS':w+'/assets','ORCA_PRIVACY_PROBE':w+'/probe','ORCA_PROOF_EXTRA':w+'/extra.sh'}},open(w+'/job.plist','wb'))
PY
    launchctl bootstrap "gui/$(id -u)" "$W/job.plist"; for _ in $(seq 600); do launchctl print "gui/$(id -u)/$J" 2>/dev/null | grep -q 'last exit code = [0-9]' && break; sleep 2; done
    launchctl print "gui/$(id -u)/$J" | grep 'last exit'; launchctl bootout "gui/$(id -u)/$J"; grep -E 'ok:|FAILED|Error' "$W/$p.log" | cut -c1-170; grep -E '^\[(handover|load|strike|registered)\]' "$W/$p.log"; done ;;
sum) cd "$W" || exit 9; plutil -convert json -o /dev/null privacy-node.json 2>/dev/null; for p in privacy-node privacy-bun-jit; do [ -f $p.json ] || continue; echo "== $p"; /usr/bin/python3 - "$W/$p.json" <<'PY'
import json,sys
r=json.load(open(sys.argv[1])); a=r.get('askers',{})
print('error',r.get('error')); t=a.get('terminal',{}); print('responsible',t.get('responsible','')[-120:]); print('resolves',t.get('resolvesTo')); print('decisions',json.dumps(t.get('decisions'),sort_keys=True)); print('extra',r.get('extra'))
for l in r.get('privacyLog',{}).get('entries',[])[:0]: print('log',l[:420])
print('identity',{k:(v['identifier'],v['uuid']) for k,v in r.items() if k.endswith('Identity')})
PY
  done ;;
who) LSD() { "$LS" -dump Bundle | grep '^path:.*Orca' | sed 's/  */ /g; s/ (0x.*//' | sort; }; cd "$W" || exit 9; N=$W/r.noindex/app-new/Orca.app; mkdir -p "$W/r.noindex/bun"; zstd -dqc "assets/good/$Z" 2>/dev/null | tar -xf - -C "$W/r.noindex/bun" || python3 -c 'print("no zstd")'
  LSD > k; for p in "$N" "$N/Contents/Helpers/Orca Agents.app" "$W/r.noindex/bun/Orca Agents.app"; do [ -d "$p" ] || { echo "no $p"; continue; }; for c in "codesign -dvvv" "codesign --verify --deep --strict" "codesign --verify --strict --check-notarization -R=notarized" "spctl -a -vv -t exec" "xcrun stapler validate"; do $c "$p" >/dev/null 2>&1; sleep 2; LSD > n; echo "[who] $c ${p#$W/}: $(comm -13 k n | tr '\n' ';')"; mv n k; done; done ;;
clean) for l in $(launchctl list | awk '{print $3}' | grep '^com.stablyai.orca.terminal.'); do for d in "$W"/r.noindex/orca-proof-*; do [ -d "$d" ] && case $l in com.stablyai.orca.terminal.$(key "$d").*) echo "removing my job $l"; launchctl bootout "gui/$(id -u)/$l";; esac; done; done
  ps axww -o pid=,args= | grep "$W/" | grep -v -e grep -e m4air.sh | cut -c1-150
  find "$W" -name '*.app' -maxdepth 9 -prune -print 2>/dev/null | while read -r b; do "$LS" -u "$b" 2>/dev/null; done
  [ "$W" = "$REAL/orca-macd-check" ] && rm -rf "$W"; ls -d "$W" 2>&1 ;;
esac
