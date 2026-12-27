# LAB ONLY, disposable CI machine: the built-in OpenSSH server plus one ordinary (non-admin) user.
param([string]$User='labuser',[string]$Shell='cmd',[string]$Defender='off')
$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'
if (-not $env:GITHUB_ACTIONS) { exit 9 }
$cap = Get-WindowsCapability -Online -Name 'OpenSSH.Server*'
"capability: $($cap.Name) $($cap.State)"
if ($cap.State -ne 'Installed') { Add-WindowsCapability -Online -Name $cap.Name | Out-Null }
$exe="$env:SystemRoot\System32\OpenSSH\sshd.exe"; "sshd $((Get-Item $exe).VersionInfo.FileVersion)"
New-Item -ItemType Directory -Force C:\lab, C:\lab\bin, C:\ProgramData\ssh | Out-Null
Copy-Item (Get-Command node).Source C:\lab\bin\node.exe -Force
Copy-Item lab\win\kiro-cli.js C:\lab\bin\ -Force
Set-Content C:\lab\bin\kiro-cli.cmd '@"C:\lab\bin\node.exe" "%~dp0kiro-cli.js" %*' -Encoding ascii
$p = [Environment]::GetEnvironmentVariable('Path','Machine'); [Environment]::SetEnvironmentVariable('Path',"C:\lab\bin;$p",'Machine')
[Environment]::SetEnvironmentVariable('ORCA_BACKGROUND_LAUNCH','1','Machine'); [Environment]::SetEnvironmentVariable('ORCA_TELEMETRY_DISABLED','1','Machine')
$chrome = "$env:ProgramFiles\Google\Chrome\Application\chrome.exe","${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe" | ? { Test-Path $_ } | select -First 1
"browser: $chrome"; [Environment]::SetEnvironmentVariable('ORCA_BROWSER_EXECUTABLE',$chrome,'Machine')
[Environment]::SetEnvironmentVariable('DO_NOT_TRACK','1','Machine')
$pw = ConvertTo-SecureString ("Aa1!" + [guid]::NewGuid()) -AsPlainText -Force
New-LocalUser $User -Password $pw | Out-Null
Add-LocalGroupMember -SID S-1-5-32-545 -Member $User -ErrorAction SilentlyContinue
if (-not (Test-Path C:\lab\id)) { ssh-keygen -q -t ed25519 -N "" -f C:\lab\id; icacls C:\lab\id /inheritance:r /grant "${env:USERNAME}:F" | Out-Null }
Copy-Item C:\lab\id.pub C:\ProgramData\ssh\lab_keys -Force
icacls C:\ProgramData\ssh\lab_keys /inheritance:r /grant '*S-1-5-18:F' '*S-1-5-32-544:F' | Out-Null
@('Port 22','AuthorizedKeysFile C:/ProgramData/ssh/lab_keys','PasswordAuthentication no','StrictModes no','MaxSessions 100','LogLevel VERBOSE','SyslogFacility LOCAL0','Subsystem sftp sftp-server.exe') | Set-Content C:\ProgramData\ssh\sshd_config -Encoding ascii
New-Item 'HKLM:\SOFTWARE\OpenSSH' -Force | Out-Null
$sh = @{ powershell="$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe"; bash='C:\Program Files\Git\bin\bash.exe' }[$Shell]
if ($sh) { New-ItemProperty 'HKLM:\SOFTWARE\OpenSSH' DefaultShell -Value $sh -Force | Out-Null }
if ($Defender -eq 'on') {
  Set-MpPreference -DisableRealtimeMonitoring $false -DisableBehaviorMonitoring $false -DisableIOAVProtection $false -DisableScriptScanning $false -MAPSReporting Advanced -SubmitSamplesConsent NeverSend -CloudBlockLevel High
  Get-MpPreference | % ExclusionPath | ? { $_ } | % { Remove-MpPreference -ExclusionPath $_ }
  # Audit only: which of the common enterprise attack-surface rules would fire.
  $rules='01443614-cd74-433a-b99e-2ecdc07bfc25','d1e49aac-8f56-4280-b9ba-993a6d77406c','5beb7efe-fd9a-4556-801d-275e5ffc04cc','c0033c00-d16d-4114-a5a0-dc9b3a7d2ceb','b2b3f03d-6a65-4f7b-a9c7-1c7ef74a9ba4'
  Add-MpPreference -AttackSurfaceReductionRules_Ids $rules -AttackSurfaceReductionRules_Actions (@('AuditMode')*$rules.Count)
  Start-Sleep 5
}
try { Get-MpComputerStatus | select AMServiceEnabled,AntivirusEnabled,RealTimeProtectionEnabled,BehaviorMonitorEnabled,AMProductVersion,AntivirusSignatureLastUpdated | fl | Out-String } catch { "no Defender: $_" }
Restart-Service sshd; Start-Sleep 2; Get-Service sshd | ft -auto | Out-String
[Environment]::SetEnvironmentVariable('LABUSER',$User)
# A real login must work before anything else counts.
$who = & ssh -i C:\lab\id -o StrictHostKeyChecking=no -o UserKnownHostsFile=C:/lab/known -o IdentitiesOnly=yes -o BatchMode=yes "$User@127.0.0.1" whoami 2>&1 | Out-String
"login says: $($who.Trim())"
if ($who -notmatch "(?m)(^|\\)$User\s*$") { Get-WinEvent -LogName OpenSSH/Operational -MaxEvents 20 -ErrorAction SilentlyContinue | % Message; Get-Content C:\ProgramData\ssh\logs\sshd.log -Tail 30 -ErrorAction SilentlyContinue; throw 'SSH LOGIN FAILED' }
"LOGIN_OK"
