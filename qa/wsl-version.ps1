# Runner only: replaces the installed WSL by an official release package from microsoft/WSL, checked by its SHA-256. The distros stay registered
param([string]$Version, [string]$Sha256)
$ErrorActionPreference = 'Stop'; if ($env:GITHUB_ACTIONS -ne 'true') { throw 'only on a GitHub runner' }
$f = "$env:RUNNER_TEMP\wsl.$Version.msi"; Invoke-WebRequest "https://github.com/microsoft/WSL/releases/download/$($Version -replace '\.0$','')/wsl.$Version.x64.msi" -OutFile $f
$h = (Get-FileHash $f -Algorithm SHA256).Hash.ToLower(); if ($h -ne $Sha256) { throw "SHA-256 is $h" }; "package ok, signer: $((Get-AuthenticodeSignature $f).SignerCertificate.Subject)"
wsl.exe --shutdown; Start-Sleep 5
$old = Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\*' | Where-Object { $_.DisplayName -eq 'Windows Subsystem for Linux' -and $_.PSChildName -like '{*}' }
foreach ($o in $old) { $p = Start-Process msiexec -ArgumentList '/x', $o.PSChildName, '/qn', '/norestart' -Wait -PassThru; "removed $($o.DisplayVersion): $($p.ExitCode)" }
$p = Start-Process msiexec -ArgumentList '/i', "`"$f`"", '/qn', '/norestart' -Wait -PassThru; "installed ${Version}: $($p.ExitCode)"; Start-Sleep 5
