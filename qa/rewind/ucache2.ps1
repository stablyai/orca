$env:QA_ONLY='^ucache home true|^usub '; foreach($b in 'pr','main'){ node qa/rewind/run.mjs $b "$pwd\out-$b\lib.cjs" modes }
exit 0
