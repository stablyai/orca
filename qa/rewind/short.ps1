$env:QA_ONLY='^fault (home|windows) middle$|^held Read y'; foreach($b in 'main','pr'){ node qa/rewind/run.mjs $b "$pwd\out-$b\lib.cjs" fault }
$env:QA_ONLY='^letter'; node qa/rewind/run.mjs main "$pwd\out-main\lib.cjs" recheck
