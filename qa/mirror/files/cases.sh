#!/bin/bash
# cases.sh <mode name> <facts|run|crash|taken|again|plain|stop> : runs as the plain user of our throwaway distro. Prints results only: no addresses, no environment
ulimit -c 0; cd ~ || exit 1; [ "$(cat /etc/qamove-ours 2>/dev/null)" = ours ] || { echo "NOT OUR DISTRO"; exit 9; }
MODE=$1; S=$(ls -d ~/.orca-remote/orcad-* | head -1); PAT="[.]orca-remote/orcad-[^/ ]*/"; RT=$(cat ~/rt); P=46800; U=~/qa-data; ms() { date +%s%3N; }
srv() { pgrep -u "$(id -u)" -f "$PAT" | tr '\n' ' '; }
stopall() { pkill -KILL -u "$(id -u)" -f "$PAT"; sleep 1; [ -z "$(srv)" ] || echo "STILL RUNNING $(srv)"; }
rows() { cat /proc/net/tcp /proc/net/tcp6 | awk -v h="$(printf '%04X' "$1")" '{split($2,a,":");split($3,b,":");if(a[2]==h)print "local st="$4;if(b[2]==h)print "remote st="$4}' | sort | uniq -c | tr -s ' \n' ' ;'; }
launch() { # <label>
  local t=$(ms) out rc; out=$(env -i HOME="$HOME" USER=u LOGNAME=u SHELL=/bin/bash PATH=/usr/local/bin:/usr/bin:/bin WSL_DISTRO_NAME=qamove1m timeout 90 sh ~/launch.sh 2>&1); rc=$?
  local a=$(( $(ms) - t )) r=no; case "$out" in *ORCAD_LAUNCH_SPAWNED*) for i in $(seq 300); do grep -q orca_server_ready "$S/.orcad-readiness" 2>/dev/null && { r="$(( $(ms) - t )) ms"; break; }; sleep 0.1; done;; esac
  echo "RESULT $MODE | $1 | exit $rc | answer after $a ms | $(echo "$out" | grep -oE 'ORCAD_LAUNCH_[A-Z_]+(=[A-Za-z0-9_:.@-]*)?' | tr '\n' ' ') | server ready: $r | server is on $(grep -oE "127[.]0[.]0[.]1:[0-9]+" "$S/.orcad-readiness" 2>/dev/null | sort -u | tr "\n" " ") | port rows now: $(rows $P)"; }
case "$2" in
facts) echo "FACTS $MODE | networking $(wslinfo --networking-mode) | kernel $(uname -r) | leftover servers: $(srv)"
  for p in 46801 45678 1; do "$RT" -e 'const p=+process.argv.at(-1),t=Date.now(),fs=require("fs"),s=require("net").connect(p,"127.0.0.1"),h=p.toString(16).toUpperCase().padStart(4,"0"),look=()=>fs.readFileSync("/proc/net/tcp","utf8").split("\n").map(l=>l.trim().split(/\s+/)).filter(c=>c[2]?.endsWith(":"+h)).map(c=>"st="+c[3]).join(",")||"none";let mid="";setTimeout(()=>mid=look(),1500);const d=(e)=>{console.log(`CLOSED PORT ${p} | ${e} after ${Date.now()-t} ms | its row in /proc/net/tcp after 1.5 s: ${mid||"ended before"}`);process.exit()};s.on("error",e=>d(e.code));s.on("connect",()=>d("CONNECTED"));setTimeout(()=>d("HANGS"),12000)' "$p"; done;;
run) stopall; rm -rf "$U"; rm -f "$S"/.orcad-readiness "$S"/.orcad-pid*
  launch "normal start"; launch "start while it runs"; echo "SERVER $(srv | wc -w) processes; files: $(cd "$U" 2>/dev/null && ls orca-runtime.json orcad.lock 2>/dev/null | tr '\n' ' ')$(ls "$S/.orcad-readiness" 2>/dev/null | xargs -r -n1 basename)";;
crash) stopall; echo "LEFT AFTER THE CRASH $(cd "$U" && ls orca-runtime.json orcad.lock 2>/dev/null | tr '\n' ' ') readiness $(stat -c %s "$S/.orcad-readiness" 2>/dev/null)"; launch "start after a crash, all files left"
  stopall; rm -rf "$U/orcad.lock"; launch "start after a crash, no orcad.lock"
  stopall; rm -rf "$U/orcad.lock" "$U/orca-runtime.json"; launch "start after a crash, only .orcad-readiness left";;
taken) stopall; "$RT" -e 'require("net").createServer(()=>{}).listen(+process.argv.at(-1),"127.0.0.1",()=>console.log("up"));setTimeout(()=>process.exit(),100000)' "$P" >/tmp/holder 2>&1 & H=$!; sleep 2; echo "HOLDER $(cat /tmp/holder)"; launch "port in use by another program that never answers"; kill $H; sleep 1;;
again) echo "LEFT AFTER THE DISTRO ENDED $(cd "$U" && ls orca-runtime.json orcad.lock 2>/dev/null | tr '\n' ' ') servers: $(srv)"; launch "start after the distro was ended under a running server";;
plain) launch "$3";;
stop) stopall;;
esac
