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

# Only the crash check; the others passed in run 51991240805.
export C=a7 PORT=22907; up a7 22907
NAME="9a install and switch" PROFILE=pC POLICY="$(pol 8)" CONNECTS=3 BETWEEN='term auto' run; say "$(term check)"; state
NAME="9 server crashes repeatedly" PROFILE=pC POLICY="$(pol 8)" PAUSE=6000 CONNECTS=6 BETWEEN='docker exec $C pkill -SEGV -u dev -x orcad; echo killed $?' run; say "$(term check)"; state
docker exec a7 cat /home/dev/.orca-remote/orcad-runtime-fallback.json | tee -a "$R"
NAME="10 next launch after the crashes" PROFILE=pC POLICY="$(pol 8)" CONNECTS=2 run; say "$(term check)"; state
say CHECKS_DONE; exit 0
export C=a1 PORT=22901; up a1 22901
NAME="1 no policy entry, opted in: nothing happens" PROFILE=pA CONNECTS=2 run; state
NAME="2 install and switch" PROFILE=pA POLICY=$ON CONNECTS=3 BETWEEN='term auto' run; say "$(term check)"; state
NAME="3 second desktop" PROFILE=pB POLICY=$ON CONNECTS=2 BETWEEN='term check' run; say "$(term check)"; state
git diff --quiet HEAD -- src || say "SRC DIRTY"
git checkout -q "$BASE" -- src
NAME="8 app from before this change, second desktop" PROFILE=pOld POLICY=$ON CONNECTS=2 run; say "$(term check)"; state
NAME="8b app from before this change, first on a fresh host" ; export NAME; C=a2 PORT=22902; up a2 22902; PROFILE=pOld2 POLICY='{"revision":5,"helpers":{"linux-server":{"killSwitch":false,"rolloutPercent":0},"linux-server-arm64":{"killSwitch":false,"rolloutPercent":0}}}' CONNECTS=3 run; state
git checkout -q HEAD -- src; docker rm -f a2 >/dev/null; C=a1 PORT=22901
NAME="4 opt-out" PROFILE=pA POLICY=$ON OPTOUT=1 CONNECTS=2 run; say "$(term check)"; state
NAME="5 opted in again" PROFILE=pA POLICY=$ON CONNECTS=2 run; say "$(term check)"; state
NAME="6 switched off for everyone" PROFILE=pA POLICY="$(pol 6 true)" CONNECTS=1 run; say "$(term check)"; state
NAME="7 on again" PROFILE=pA POLICY="$(pol 7)" CONNECTS=2 run; say "$(term check)"; state
docker rm -f a1 >/dev/null; C=a7 PORT=22907; up a7 22907
NAME="9a install and switch" PROFILE=pC POLICY="$(pol 8)" CONNECTS=3 BETWEEN='term auto' run; say "$(term check)"; state
NAME="9 server crashes repeatedly" PROFILE=pC POLICY="$(pol 8)" CONNECTS=5 BETWEEN='docker exec $C pkill -SEGV -u dev -x orcad; sleep 3; echo killed; term check' run; say "$(term check)"; state
NAME="10 next launch after the crashes" PROFILE=pC POLICY="$(pol 8)" CONNECTS=2 run; say "$(term check)"; state
docker rm -f a7 >/dev/null

C=a3 PORT=22903; up a3 22903
NAME="11 older version on Bun" PROFILE=pU POLICY=$ON CONNECTS=3 run; state
APPV=$V2 TPL=tpl2 REL=rel2; export APPV TPL REL
NAME="12 update" PROFILE=pU POLICY=$ON CONNECTS=3 run; state
NAME="13 next launch after the update" PROFILE=pU POLICY=$ON CONNECTS=2 BETWEEN='term create' run; say "$(term check)"; state
docker rm -f a3 >/dev/null
APPV=$V1 TPL=tpl1 REL=rel1; C=a4 PORT=22904; up a4 22904
NAME="14 older version on Bun with a terminal open" PROFILE=pT POLICY=$ON CONNECTS=3 BETWEEN='term auto' run
APPV=$V2 TPL=tpl2 REL=rel2
NAME="15 update with a terminal open" PROFILE=pT POLICY=$ON CONNECTS=3 run; say "$(term check)"; state
docker rm -f a4 >/dev/null
APPV=$V1 TPL=tpl1 REL=rel1

for mode in bootid nobootid; do for srv in node bun; do
  C=a5 PORT=22905; up a5 22905 --privileged
  [ $mode = nobootid ] && docker exec a5 mount -t tmpfs none /proc/sys/kernel/random
  say "$mode: boot id file: $(docker exec a5 sh -c 'cat /proc/sys/kernel/random/boot_id >/dev/null 2>&1 && echo there || echo missing')"
  P=''; [ $srv = bun ] && P=$ON
  NAME="16 chat, $mode, $srv server" PROFILE=p-$mode-$srv POLICY=$P CONNECTS=3 CHAT=1 CHATAT=2 BETWEEN='term auto' run
  sleep 25; say "$(term check)"; docker exec a5 cat /home/dev/kiro.log 2>&1 | tail -6 | tee -a "$R"; state; docker rm -f a5 >/dev/null
done; done
C=a6 PORT=22906; up a6 22906
NAME="17 damaged download" PROFILE=pD POLICY=$ON CORRUPT=1 CONNECTS=2 run; state
NAME="18 good download" PROFILE=pD POLICY=$ON CONNECTS=2 run; state
docker rm -f a6 >/dev/null
say CHECKS_DONE
