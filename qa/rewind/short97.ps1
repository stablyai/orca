./qa/addon.ps1
$env:QA_ONLY='^ordinary|^fault (home|windows) (first|last$)'; foreach($b in 'pr','main'){ node qa/rewind/run.mjs $b "$pwd\out-$b\lib.cjs" fault }
$plain='^links: plain project.*, to nothing'
$env:QA_ONLY=$plain+'|^links: agent puts it in place of a tracked (file|folder), to [^,]+$'; foreach($b in 'pr','main'){ node qa/rewind/run.mjs $b "$pwd\out-$b\lib.cjs" kinds }
$env:QA_ONLY=$plain+'|^links: agent puts it in place of a tracked (file|folder), to (folder in the repo|nothing)'
foreach($v in 'wsl$','letter'){ $env:QA_VIA=$v; foreach($b in 'pr','main'){ node qa/rewind/run.mjs $b "$pwd\out-$b\lib.cjs" kinds } }
exit 0
