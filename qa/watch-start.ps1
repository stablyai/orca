# round 1 in the background, so finished steps can upload what is known even if the runner dies later
$o="$env:GITHUB_WORKSPACE\qa-out\r1"; New-Item -ItemType Directory -Force $o | Out-Null; $env:QA_OUT=$o
"harness $(git -C qa-harness rev-parse --short HEAD), app $(git rev-parse HEAD) tree $(git write-tree)"
Start-Process pwsh -WindowStyle Hidden -ArgumentList '-NoProfile','-File','qa-harness/qa/watch-load.ps1',$o -RedirectStandardOutput "$o\load.txt" -RedirectStandardError "$o\load-err.txt"
$p=Start-Process node -WindowStyle Hidden -PassThru -ArgumentList "qa-harness/qa/rounds/$env:QA_NAME/1.mjs" -RedirectStandardOutput "$o\console.txt" -RedirectStandardError "$o\console-err.txt"
Set-Content "$o\pid.txt" $p.Id; "node pid $($p.Id)"
