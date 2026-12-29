$env:QA_ONLY='^[01] '; foreach($b in 'pr','main'){ node qa/rewind/run.mjs $b "$pwd\out-$b\lib.cjs" dlinks }
exit 0
