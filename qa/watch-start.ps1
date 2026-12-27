# round 1 as a scheduled task of the signed-in user: the runner ends every process of a step with that step
$o="$env:GITHUB_WORKSPACE\qa-out\r1"; New-Item -ItemType Directory -Force $o | Out-Null; $env:QA_OUT=$o
"harness $(git -C qa-harness rev-parse --short HEAD), app $(git rev-parse HEAD) tree $(git write-tree)"
Get-ChildItem env: | Where-Object { $_.Name -match '^(PATH|PATHEXT|GITHUB_WORKSPACE|RUNNER_TEMP|QA_\w+|PNPM_HOME|CI)$' } | ForEach-Object { [pscustomobject]@{n=$_.Name;v=$_.Value} } | Export-Clixml "$env:RUNNER_TEMP\watch-env.xml"
$a=New-ScheduledTaskAction -Execute (Get-Process -Id $PID).Path -Argument "-NoProfile -WindowStyle Hidden -File `"$PSScriptRoot\watch-run.ps1`" `"$env:RUNNER_TEMP\watch-env.xml`"" -WorkingDirectory $env:GITHUB_WORKSPACE
$who=New-ScheduledTaskPrincipal -UserId "$env:COMPUTERNAME\$env:USERNAME" -LogonType Interactive -RunLevel Highest
Register-ScheduledTask -TaskName qa-watch -Action $a -Principal $who -Settings (New-ScheduledTaskSettingsSet -Priority 4 -AllowStartIfOnBatteries) -Force | Out-Null
Start-ScheduledTask -TaskName qa-watch
for($i=0;$i -lt 60 -and -not (Test-Path "$o\pid.txt");$i++){ Start-Sleep 1 }
if(-not (Test-Path "$o\pid.txt")){ Get-ScheduledTaskInfo qa-watch; throw 'the round did not start' }
$n=Get-Process -Id ([int](Get-Content "$o\pid.txt")); "node pid $($n.Id) session $($n.SessionId)"
