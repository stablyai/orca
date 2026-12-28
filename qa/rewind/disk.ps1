# a linked worktree on another Linux disk than its repo
foreach($b in 'main','pr'){ node qa/rewind/run.mjs $b "$pwd\out-$b\lib.cjs" disk }
