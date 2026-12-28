$env:QA_ONLY='^junction'; foreach($b in 'pr','main'){ node qa/rewind/run.mjs $b "$pwd\out-$b\lib.cjs" fault }
$env:QA_ONLY='^(?!junction)'; foreach($b in 'pr','main'){ node qa/rewind/run.mjs $b "$pwd\out-$b\lib.cjs" fault }
Remove-Item env:QA_ONLY
$hold=Start-Process wsl.exe -ArgumentList '-d','qarun','-u','u','--exec','sleep','1200' -PassThru -WindowStyle Hidden; Start-Sleep 4
$env:LOPS='wsl$'; node qa/rewind/linkops.mjs
