# args: command file, rounds, shell, parallel
C=/tmp/racec.$$; D=$(mktemp -d /tmp/race.XXXX); mkdir $C; L=$D/.install-lock; two=0; none=0; n=0
i=0; while [ $i -lt $4 ]; do sed "s#/tmp/labd/#$D/#g; s/3f0c9a1e-1111-4222-8333-444455556666/3f0c9a1e-1111-4222-8333-4444555500$((i+10))/g" $1 > $C/c.$i; i=$((i+1)); done
while [ $n -lt $2 ]; do rm -rf "$L" "$L".*; rm -f $C/r.* $C/e.*; i=0; while [ $i -lt $4 ]; do ( $3 -c "$(cat $C/c.$i)" > $C/r.$i 2>$C/e.$i; echo "code $?" >> $C/e.$i ) & i=$((i+1)); done; wait
 w=$(grep -lx OK $C/r.* | wc -l); [ $w -gt 1 ] && { two=$((two+1)); echo "round $n: $w winners: $(grep -lx OK $C/r.* | xargs -n1 basename | tr '\n' ' ') owner $(cat $L/.orca-fence-owner)"; grep -h . $C/e.* | sort | uniq -c | head -5; }; [ $w = 0 ] && none=$((none+1)); n=$((n+1)); done
echo "$1 $3: rounds $2 two $two none $none"; rm -rf $D $C
