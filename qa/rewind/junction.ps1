$env:QA_ONLY='^junction'; foreach($b in 'main','pr'){ node qa/rewind/run.mjs $b "$pwd\out-$b\lib.cjs" fault }
