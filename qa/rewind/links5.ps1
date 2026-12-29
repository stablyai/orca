$env:QA_ONLY='^junction'; foreach($b in 'pr','main'){ node qa/rewind/run.mjs $b "$pwd\out-$b\lib.cjs" fault }
$env:QA_ONLY='^links: (agent puts it|tracked link)'; foreach($b in 'pr','main'){ node qa/rewind/run.mjs $b "$pwd\out-$b\lib.cjs" kinds }
$env:QA_ONLY='^(?!junction)'; foreach($b in 'pr','main'){ node qa/rewind/run.mjs $b "$pwd\out-$b\lib.cjs" fault }
exit 0
