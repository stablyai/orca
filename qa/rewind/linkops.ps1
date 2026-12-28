$env:WSL_UTF8='1'
$hold=Start-Process wsl.exe -ArgumentList '-d','qarun','-u','u','--exec','sleep','3000' -PassThru -WindowStyle Hidden; Start-Sleep 4
node qa/rewind/linkops.mjs
bun qa/rewind/linkops.mjs
foreach($b in 'pr','main'){ node qa/rewind/run.mjs $b "$pwd\out-$b\lib.cjs" kinds }
