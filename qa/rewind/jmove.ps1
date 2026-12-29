./qa/addon.ps1
foreach($b in 'main','pr'){ node qa/rewind/run.mjs $b "$pwd\out-$b\lib.cjs" jmove }
$env:QA_MAIN_LINKS='1'; $env:QA_ONLY='^link |^moved .*(worktree|copy)|^old |^old, then|^plain '
foreach($b in 'main','pr'){ node qa/rewind/run.mjs $b "$pwd\out-$b\lib.cjs" recheck }
exit 0
