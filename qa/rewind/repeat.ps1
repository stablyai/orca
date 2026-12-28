foreach($b in 'main','pr'){ foreach($p in 'recheck','again','disk'){ node qa/rewind/run.mjs $b "$pwd\out-$b\lib.cjs" $p } }
