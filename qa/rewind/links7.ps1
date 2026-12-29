$env:QA_ONLY='^linked folder|ordinary|^junction'; foreach($b in 'pr','main'){ node qa/rewind/run.mjs $b "$pwd\out-$b\lib.cjs" fault }
$env:QA_ONLY='^links: agent puts it in place of a tracked (file|folder), to (folder in the repo|nothing)'
foreach($v in 'wsl$','letter'){ $env:QA_VIA=$v; foreach($b in 'pr','main'){ node qa/rewind/run.mjs $b "$pwd\out-$b\lib.cjs" kinds } }; Remove-Item env:QA_VIA
$env:QA_ONLY='^links: (agent puts it|tracked link)'; foreach($b in 'pr','main'){ node qa/rewind/run.mjs $b "$pwd\out-$b\lib.cjs" kinds }
$env:QA_ONLY='^(?!junction|linked folder|ordinary)'; foreach($b in 'pr','main'){ node qa/rewind/run.mjs $b "$pwd\out-$b\lib.cjs" fault }
exit 0
