param([int]$n)
$f="qa-harness/qa/rounds/$env:QA_NAME/$n.mjs"; $e=(Get-Date).AddMinutes(40)
function Out-Var($s){ Add-Content $env:GITHUB_OUTPUT $s }
while(-not (Test-Path $f) -and -not (Test-Path "qa-harness/qa/rounds/$env:QA_NAME/stop") -and (Get-Date) -lt $e){
  Start-Sleep 8; git -C qa-harness fetch -q --depth 1 origin test-only/wsl-windows-qa; git -C qa-harness reset -q --hard FETCH_HEAD }
if(-not (Test-Path $f)){ "no round $n"; Out-Var 'stop=true'; exit 0 }
Out-Var 'ran=true'; $env:QA_OUT="$env:GITHUB_WORKSPACE\qa-out\r$n"
"round $n at harness $(git -C qa-harness rev-parse --short HEAD), app $(git rev-parse HEAD) tree $(git write-tree)"
# a round that hangs is ended, so that its log is uploaded; its own limit in minutes is in the file `limit`
$lim=30; $lf="qa-harness/qa/rounds/$env:QA_NAME/limit"; if(Test-Path $lf){ $lim=[int](Get-Content $lf -Raw) }
New-Item -ItemType Directory -Force $env:QA_OUT | Out-Null
function Size { try { $m=Get-CimInstance Win32_OperatingSystem -OperationTimeoutSec 10; $d=(Get-PSDrive -PSProvider FileSystem | Where-Object { $_.Name -in 'C','D' } | ForEach-Object { "$($_.Name) $([math]::Round($_.Free/1GB,1)) GB" }) -join ', '; $v=(Get-Process vmmem* -ErrorAction SilentlyContinue | Measure-Object WorkingSet64 -Sum).Sum
  "SIZE $((Get-Date).ToUniversalTime().ToString('HH:mm:ss')) free memory $([math]::Round($m.FreePhysicalMemory/1KB)) of $([math]::Round($m.TotalVisibleMemorySize/1KB)) MB, free commit $([math]::Round($m.FreeVirtualMemory/1KB)) MB, WSL $([math]::Round($v/1MB)) MB, free disk $d" } catch { "SIZE failed: $($_.Exception.Message)" } }
$p=Start-Process node -ArgumentList $f -NoNewWindow -PassThru; $null=$p.Handle; $t=Get-Date
while($true){ $l=Size; $l; Add-Content "$env:QA_OUT\sizes.txt" $l; if($p.WaitForExit(60000)){ break }
  if(((Get-Date)-$t).TotalMinutes -ge $lim){ $l="VERDICT NO RESULT the round was ended after its limit of $lim minutes"; $l; Add-Content "$env:QA_OUT\log.txt" $l; taskkill /T /F /PID $p.Id | Out-Null; exit 1 } }
"node exit $($p.ExitCode)"; exit 0
