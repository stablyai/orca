$env:QA_ONLY='^ucache |^wrap |^plain false|^windows plain'; foreach($b in 'pr','main'){ node qa/rewind/run.mjs $b "$pwd\out-$b\lib.cjs" modes }
exit 0
