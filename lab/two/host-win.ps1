# A Linux machine beside the app on Windows, reached at 127.0.0.1:2222. host-win.ps1 <public key>
param([string]$key)
$ErrorActionPreference = 'Stop'
$up = Join-Path $env:RUNNER_TEMP 'up'; New-Item -ItemType Directory -Force $up | Out-Null
foreach ($f in @("$PSScriptRoot/../ui/seed.sh", "$PSScriptRoot/host-setup.sh", "$PSScriptRoot/pace.py")) { [IO.File]::WriteAllText((Join-Path $up (Split-Path $f -Leaf)), ([IO.File]::ReadAllText((Resolve-Path $f)) -replace "`r`n", "`n")) }
[IO.File]::WriteAllText((Join-Path $up 'key.pub'), ([IO.File]::ReadAllText($key) -replace "`r`n", "`n"))
$drive = $up.Substring(0, 1).ToLower(); $wsl = "/mnt/$drive" + ($up.Substring(2) -replace '\\', '/')
wsl.exe -d Ubuntu -u root --exec /bin/bash -c "cp -r '$wsl' /tmp/up; chmod -R a+rX /tmp/up; cp /tmp/up/pace.py /usr/local/bin/; bash /tmp/up/host-setup.sh /tmp/up/key.pub /tmp/up/seed.sh"
if ($LASTEXITCODE -ne 0) { throw 'host setup failed' }
# WSL ends its processes with the last session, so this one stays.
Start-Process wsl.exe -ArgumentList '-d', 'Ubuntu', '-u', 'root', '--exec', '/usr/sbin/sshd', '-D', '-e', '-p', '2222', '-o', 'MaxStartups=100', '-o', 'UsePAM=yes' -WindowStyle Hidden
foreach ($i in 1..30) { if ((Test-NetConnection 127.0.0.1 -Port 2222 -WarningAction SilentlyContinue).TcpTestSucceeded) { break }; Start-Sleep 1 }
