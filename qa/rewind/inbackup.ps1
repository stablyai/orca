$env:QA_ONLY='^links: (tracked link|agent puts it).*the rewind fails'; foreach($b in 'pr','main'){ node qa/rewind/run.mjs $b "$pwd\out-$b\lib.cjs" kinds }
exit 0
