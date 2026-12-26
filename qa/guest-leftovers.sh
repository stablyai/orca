#!/bin/bash
# as u, in a throwaway distro: what an earlier Orca server leaves behind, with something silent on its port. Synthetic, no real server data
P=46811 L=/tmp/qa-silent.log
case "$1" in
  clean) pkill -f qa-silent-port; rm -rf ~/.orca ~/.orca-remote $L; ls -A ~ | tr '\n' ' ';;
  # a server that ran before PID markers named their boot: only its data folder can say whether it is gone
  unmark) find ~/.orca-remote -maxdepth 5 -name '.orcad-pid*' -print -delete;;
  plant) mkdir -p ~/.orca; printf '{"runtimeId":"qa-left","pid":4242,"transports":[{"kind":"websocket","endpoint":"ws://127.0.0.1:%s"}]}' $P > ~/.orca/orca-runtime.json
    setsid node -e 'const f=require("fs");require("net").createServer(s=>{f.appendFileSync(process.argv[2],Date.now()+"\n");s.on("error",()=>{});s.resume()}).listen(+process.argv[1],"127.0.0.1")' $P $L qa-silent-port >/dev/null 2>&1 </dev/null &
    sleep 1; ss -ltn | grep -c ":$P ";;
  # the silent program ends, so the leftover files are provably nobody's
  quiet) pkill -f qa-silent-port; sleep 0.2; echo "listening $(ss -ltn | grep -c ":$P "), asked $(cat $L 2>/dev/null | wc -l) times";;
  look) echo "asked $(cat $L 2>/dev/null | wc -l) times"; ls -la ~/.orca 2>/dev/null | grep -E 'orca-runtime|orcad.lock';;
esac
