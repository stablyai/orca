#!/bin/bash
# args: folder on the disk, rounds, case (fresh|takeover|mixed), then name=command-folder pairs that take turns. SH: the shell.
D=$1/w; ROUNDS=$2; CASE=$3; shift 3; C=$(mktemp -d); mkdir -p "$D"; L=$D/.install-lock; SH=${SH:-sh}; bad=0
T=3f0c9a1e-1111-4222-8333-4444555500
for a in "$@"; do n=${a%%=*}; mkdir "$C/$n"; for i in $(seq 10 29); do k=create; [ "$CASE" = takeover ] && k=steal; [ "$CASE" = mixed ] && [ $((i % 2)) = 0 ] && k=steal
  sed "s#/tmp/labd/#$D/#g; s/3f0c9a1e-1111-4222-8333-444455556666/$T$i/g" "${a#*=}/$k" > "$C/$n/c.$i"; grep -q "$T$i" "$C/$n/c.$i" && grep -q "$D/.install-lock" "$C/$n/c.$i" || { echo "VOID: command not prepared"; exit 2; }; done; eval "two_$n=0 none_$n=0 odd_$n=0 one_$n=0"; done
for r in $(seq "$ROUNDS"); do for a in "$@"; do n=${a%%=*}; rm -rf "$D"; mkdir "$D"; rm -f "$C"/r.* "$C"/e.*
  if [ "$CASE" != fresh ]; then mkdir "$L"; printf old > "$L/.orca-fence-owner"; touch -t "$(date -d @$(($(date +%s) - 1800)) +%Y%m%d%H%M.%S)" "$L"; fi
  for i in $(seq 10 29); do ( $SH -c "$(<"$C/$n/c.$i")" > "$C/r.$i" 2> "$C/e.$i"; echo "exit $?" >> "$C/e.$i" ) & done; wait
  win=$(grep -lxE 'OK|REBOOT_OK|EXITED_OWNER_OK' "$C"/r.* | sed 's/.*\.//' | tr '\n' ' '); w=$(echo $win | wc -w); own=$(cat "$L/.orca-fence-owner" 2>/dev/null); rest=$(ls -A "$D" | grep -vx .install-lock | tr '\n' ' ')
  if [ $w -gt 1 ]; then eval "two_$n=\$((two_$n+1))"; what="TWO ($w)"; elif [ $w = 0 ]; then eval "none_$n=\$((none_$n+1))"; what=NONE; elif [ "$own" != "$T${win% }" ] || [ -n "$rest" ]; then eval "odd_$n=\$((odd_$n+1))"; what=ODD; else eval "one_$n=\$((one_$n+1))"; continue; fi
  eval "seen=\$((two_$n+none_$n+odd_$n))"; [ $seen -le 25 ] && { echo "$n round $r: $what winners [$win] owner [$own] beside it [$rest]"; cat "$C"/e.* | sort | uniq -c | sort -rn | head -4; }; done; done
echo "SYSTEM $(. /etc/os-release; echo "$PRETTY_NAME") | $(mkdir --version 2>&1 | head -1 | cut -c1-60) | disk $(df -T "$D" 2>/dev/null | tail -1 | awk '{print $2}') | shell $SH"
for a in "$@"; do n=${a%%=*}; eval "echo \"RESULT $CASE $n: rounds $ROUNDS one \$one_$n two \$two_$n none \$none_$n odd \$odd_$n\""; [ $n = fix ] && { eval "[ \$one_$n = $ROUNDS ]" || bad=1; }; done
rm -rf "$C"; exit $bad
