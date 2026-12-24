param([int]$n)
$f="qa-harness/qa/rounds/$env:QA_NAME/$n.mjs"; $e=(Get-Date).AddMinutes(18)
function Out-Var($s){ Add-Content $env:GITHUB_OUTPUT $s }
while(-not (Test-Path $f) -and -not (Test-Path "qa-harness/qa/rounds/$env:QA_NAME/stop") -and (Get-Date) -lt $e){
  Start-Sleep 8; git -C qa-harness fetch -q --depth 1 origin test-only/wsl-windows-qa; git -C qa-harness reset -q --hard FETCH_HEAD }
if(-not (Test-Path $f)){ "no round $n"; Out-Var 'stop=true'; exit 0 }
Out-Var 'ran=true'; $env:QA_OUT="$env:GITHUB_WORKSPACE\qa-out\r$n"
"round $n at harness $(git -C qa-harness rev-parse --short HEAD), app $(git rev-parse HEAD) tree $(git write-tree)"
node $f; "node exit $LASTEXITCODE"; exit 0
