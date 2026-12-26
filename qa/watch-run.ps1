param([string]$envFile)
Import-Clixml $envFile | ForEach-Object { Set-Item "env:$($_.n)" $_.v }
Set-Location $env:GITHUB_WORKSPACE; $o=$env:QA_OUT
Start-Process pwsh -WindowStyle Hidden -ArgumentList '-NoProfile','-File','qa-harness/qa/watch-load.ps1',$o -RedirectStandardOutput "$o\load.txt" -RedirectStandardError "$o\load-err.txt"
$p=Start-Process node -WindowStyle Hidden -PassThru -ArgumentList "qa-harness/qa/rounds/$env:QA_NAME/1.mjs" -RedirectStandardOutput "$o\console.txt" -RedirectStandardError "$o\console-err.txt"
Set-Content "$o\pid.txt" $p.Id; $p.WaitForExit()
