# args: disk folder, command folder, shell. The caller has mounted a small empty disk there.
D=$1; C=$2; shift 2; SH="$*"; L=$D/.install-lock; bad=0
run() { out=$($SH -c "$(cat "$C/$1")" 2>"$C/err"); code=$?; }
say() { echo "$SH | $1 | exit $code | out=$out | err=$(head -c 160 "$C/err" | tr '\n' ' ')| left=$(ls -A "$D" | grep -v -E '^(\.fsev|\.Trash|lost|\.journal|ballast)' | tr '\n' ' ')| owner=$(cat "$L/.orca-fence-owner" 2>/dev/null)"; }
ok() { if eval "$2"; then :; else echo "  WRONG: $1"; bad=1; fi; }
clean() { rm -rf "$L" "$L".* "$D/ballast"* ; }
fill() { cat /dev/zero > "$D/ballast" 2>/dev/null; i=0; while [ $i -lt 400 ] && echo x > "$D/ballast$i" 2>/dev/null && [ -s "$D/ballast$i" ]; do i=$((i+1)); done; if echo x > "$D/proof" 2>/dev/null && [ -s "$D/proof" ]; then echo "  VOID: disk not full"; bad=1; fi; rm -f "$D/proof"; }
old() { mkdir "$L"; printf old > "$L/.orca-fence-owner"; touch -m -t 200001010000 "$L"; }
none() { [ -z "$(ls -A "$D" | grep install-lock)" ]; }
clean; run create; say normal; ok taken '[ $code = 0 ] && [ "$out" = OK ] && [ "$(cat "$L/.orca-fence-owner")" = 3f0c9a1e-1111-4222-8333-444455556666 ]'
run create; say busy; ok busy '[ $code = 0 ] && [ "$out" = BUSY ] && [ "$(ls -A "$D" | grep -c install-lock)" = 1 ]'
clean; fill; run create; say full; ok refused '[ $code = 78 ] && none && grep -qi "no space left" "$C/err"'
clean; run create; say "after space is freed"; ok taken '[ "$out" = OK ]'
clean; run create-bad; say "owner cannot be moved in"; ok refused '[ $code = 78 ] && none'
clean; chmod 555 "$D"; run create; chmod 755 "$D"; say "no write permission"; ok refused '[ $code = 78 ] && none && grep -qi "permission denied" "$C/err"'
clean; old; run steal; say "take over"; ok taken '[ "$out" = OK ] && [ "$(cat "$L/.orca-fence-owner")" = 3f0c9a1e-1111-4222-8333-444455556666 ]'
clean; old; fill; run steal; say "take over, full"; ok kept '[ "$out" = BUSY ] && [ "$(cat "$L/.orca-fence-owner")" = old ]'
n=0; while [ $n -lt 15 ]; do clean; i=0; rm -f "$C"/r.*; while [ $i -lt 20 ]; do sed "s/3f0c9a1e-1111-4222-8333-444455556666/3f0c9a1e-1111-4222-8333-4444555500$((i+10))/g" "$C/create" > "$C/c.$i"; ( $SH -c "$(cat "$C/c.$i")" > "$C/r.$i" 2>/dev/null ) & i=$((i+1)); done; wait
 w=$(grep -lx OK "$C"/r.* | wc -l | tr -d ' '); [ "$w" = 1 ] && [ "$(ls -A "$D" | grep -c install-lock)" = 1 ] || { echo "  WRONG: round $n winners $w"; ls -A "$D"; bad=1; }; n=$((n+1)); done; echo "$SH | 20 at once, 15 rounds | done"
clean; rm -f "$C"/c.* "$C"/r.*; exit $bad
