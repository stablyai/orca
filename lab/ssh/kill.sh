#!/bin/bash
# SCRATCH: SSH container checks. Needs $LAB/{tpl1,tpl2,rel1,rel2}, V1, V2.
set -u; cd "$(git rev-parse --show-toplevel)"; H=$PWD/lab/ssh; ARCH=${ARCH:-arm64}
export LAB ORCA_BACKGROUND_LAUNCH=1 ORCA_TELEMETRY_DISABLED=1 DO_NOT_TRACK=1
W=src/main/managed-server/zz-lab.test.ts; R=$LAB/report.txt; : > "$R"; : > "$LAB/log2.txt"
BG=src/main/managed-server/lifecycle/orcad-bun-background-install.ts
SW=linux-server; [ "$ARCH" = arm64 ] && SW=linux-server-arm64
pol() { echo "{\"revision\":${1:-5},\"helpers\":{\"$SW\":{\"killSwitch\":${2:-false},\"rolloutPercent\":0}}}"; }
say() { echo "$@" | tee -a "$R"; }
ON=$(pol)
[ -f "$LAB/key" ] || ssh-keygen -q -t ed25519 -N '' -f "$LAB/key"
docker build -q -t armlab - <<'D' >/dev/null
FROM node:22-bookworm
RUN apt-get update -qq && apt-get install -y -qq openssh-server procps && mkdir -p /run/sshd && useradd -m -s /bin/bash dev && chmod 700 /home/dev
D
up() { # up <name> <port> [docker args]
  local n=$1 p=$2; shift 2; docker rm -f "$n" >/dev/null 2>&1
  docker run -d --name "$n" --init -p "127.0.0.1:$p:22" --memory 3g "$@" armlab sh -c 'ssh-keygen -A; exec /usr/sbin/sshd -D -e -o MaxStartups=100' >/dev/null
  docker cp "$H/kiro-cli" "$n:/usr/local/bin/kiro-cli"; docker cp "$H/term.mjs" "$n:/usr/local/term.mjs"
  docker exec -i "$n" sh -c 'mkdir -p /home/dev/.ssh /home/dev/.local/bin; cat > /home/dev/.ssh/authorized_keys; cp /usr/local/bin/kiro-cli /home/dev/.local/bin/; chmod 755 /usr/local/bin/kiro-cli /home/dev/.local/bin/kiro-cli; chmod 644 /usr/local/term.mjs; echo 20 > /home/dev/turn-seconds; chown -R dev:dev /home/dev; chmod 700 /home/dev/.ssh' < "$LAB/key.pub"
  for _ in $(seq 60); do ssh -i "$LAB/key" -o StrictHostKeyChecking=no -o UserKnownHostsFile=/dev/null -o IdentitiesOnly=yes -p "$p" dev@127.0.0.1 true 2>/dev/null && return; sleep .5; done; say "container $n did not start"
}
state() { docker exec -u dev "$C" bash -c 'cd ~; for s in $(ls -d .orca-remote/orcad-0* 2>/dev/null); do echo "  slot $s $(du -sm $s | cut -f1)MB $([ -x $s/orcad ] && echo bun || echo node)"; done
  for p in $(pgrep -u dev -f -- "--json --bind" ); do e=$(readlink /proc/$p/exe); case $e in */sh|*/bash|*/dash) continue;; esac; echo "  server $p $(basename $e) private_kb $(awk "/^Private/{s+=\$2}END{print s}" /proc/$p/smaps_rollup)"; done
  for f in $(find .orca-remote -name "agent-browser*" -type f -size +100k 2>/dev/null); do echo "  driver $f $("$f" --version 2>&1 | head -1)"; done
  echo "  files in ~/.bun: $(find .bun -type f 2>/dev/null | wc -l) $(find .bun -type f -printf "%s " 2>/dev/null)"
  echo "  daemon $(ps -eo args | grep -c "[d]aemon-entry")"; grep -o "\"crashes\":.*" .orca-remote/orcad-runtime-fallback.json 2>/dev/null | cut -c1-300 | sed "s/^/  /"' 2>&1 | tee -a "$R"; }
cat > "$LAB/term" <<'T'
#!/bin/bash
a=$1; [ "$a" = auto ] && { a=check; [ "$STEP" = 1 ] && a=create; }
echo "terminal $a: $(docker exec -u dev "$C" node /usr/local/term.mjs "$a" 2>&1 | tail -1)"
T
chmod 755 "$LAB/term"; export PATH="$LAB:$PATH"; export C
run() { # NAME=.. PROFILE=.. run
  cp "$H/zz-lab.test.ts.txt" $W; grep -q bunBackgroundWork $BG || echo 'export const bunBackgroundWork = () => running.size' >> $BG
  local s; s=$(wc -l < "$LAB/log2.txt")
  env -u SSH_AUTH_SOCK node config/scripts/test-runtime/execution-policy/run-vitest.mjs run --config config/vitest.config.ts $W --maxWorkers=1 > "$LAB/vitest.txt" 2>&1 || { say "VITEST FAILED"; tail -40 "$LAB/vitest.txt" | tee -a "$R"; }
  tail -n +$((s+1)) "$LAB/log2.txt" | grep -v "host key store" | cut -c1-420 | tee -a "$R"; rm -f $W; git checkout -q -- $BG
}
export APPV=$V1 TPL=tpl1 REL=rel1


export C
bad() { say "WRONG: $*"; }
server() { docker exec -u dev "$C" bash -c 'for p in $(pgrep -u dev -f -- "--json --bind"); do case $(readlink /proc/$p/exe) in */orcad) echo "bun $p";; */node*) echo "node $p";; esac; done'; }
must() { # must <bun|node>: exactly one server, of this kind
  SRV=$(server); [ "$(echo "$SRV" | wc -l)" = 1 ] && [ "${SRV% *}" = "$1" ] && say "SERVER $SRV, as expected" || bad "server '$SRV', expected one $1"; }
shells() { local t; t=$(docker exec -u dev "$C" node /usr/local/term.mjs checkmany 2>&1 | tail -1); say "$t"; [[ "$t" = "ALL 3 KEPT"* ]] || bad terminals; }
cat > "$LAB/many" <<'T'
#!/bin/bash
[ "$STEP" = 1 ] && docker exec -u dev "$C" node /usr/local/term.mjs many 2>&1 | tail -1 || true
T
chmod 755 "$LAB/many"
P=22920
on_bun() { # on_bun <name>: a host that serves on Bun with three live terminals
  P=$((P+1)); export C=k$1 PORT=$P PROFILE=pk$1 APPV=$V1 TPL=tpl1 REL=rel1; up "$C" "$P"; say "######## $ARCH $1"
  NAME="$1: to Bun" POLICY=$ON CONNECTS=3 BETWEEN=many run; must bun; shells; WAS=$SRV; }
back() { must node; [ "$SRV" != "$WAS" ] || bad "same process"; shells; state; NOW=$SRV; }
again() { must node; [ "$SRV" = "$NOW" ] && say "SAME SERVER $SRV" || bad "server changed from $NOW to $SRV"; shells; }

on_bun switch
NAME="switch: kill switch of this server" POLICY="$(pol 6 true)" CONNECTS=1 run; back
NAME="switch: next launch" POLICY="$(pol 6 true)" CONNECTS=2 run; again
NAME="switch: on again, the host stays on Node for this version" POLICY="$(pol 7)" CONNECTS=2 run; again
docker rm -f "$C" >/dev/null

on_bun everything
NAME="everything: kill switch of all Bun programs" POLICY=$ON GLOBAL='{"revision":6,"killSwitch":true,"rolloutPercent":0}' CONNECTS=1 run; back
NAME="everything: next launch" POLICY=$ON CONNECTS=2 run; again
docker rm -f "$C" >/dev/null

on_bun update
export APPV=$V2 TPL=tpl2 REL=rel2
NAME="update: kill switch together with a new app version" POLICY="$(pol 6 true)" CONNECTS=1 run; back
NAME="update: next launch" POLICY="$(pol 6 true)" CONNECTS=2 run; again
docker rm -f "$C" >/dev/null

# The check itself: a switch that is still on must be seen as Bun.
export V1; on_bun control
NAME="control: switch still on" POLICY="$(pol 6)" CONNECTS=1 run; must bun; [ "$SRV" = "$WAS" ] && say "CONTROL: still $SRV" || bad "control moved to $SRV"; shells
docker rm -f "$C" >/dev/null
git diff --quiet HEAD -- src || bad "src dirty"
say CHECKS_DONE; ! grep -qE 'WRONG|VITEST FAILED|FAILED:|did not start' "$R"
