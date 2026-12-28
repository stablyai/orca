$env:QA_ONLY='^junction (inside|outside)late'; foreach($b in 'main','pr'){ node qa/rewind/run.mjs $b "$pwd\out-$b\lib.cjs" fault }
