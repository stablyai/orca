$env:QA_ONLY='^linked folder|^(home|windows) ordinary|ordinary'; foreach($b in 'pr','main'){ node qa/rewind/run.mjs $b "$pwd\out-$b\lib.cjs" fault }
exit 0
