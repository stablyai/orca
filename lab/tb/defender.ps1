# LAB ONLY, disposable CI machine.
param([string]$Mode)
if (-not $env:GITHUB_ACTIONS) { exit 9 }
$ErrorActionPreference='Stop'
for ($i=0; ; $i++) { try { Set-MpPreference -DisableRealtimeMonitoring ($Mode -ne 'on'); break } catch { if ($i -ge 30) { throw }; Start-Service WinDefend -ErrorAction SilentlyContinue; Start-Sleep 5 } }
if ($Mode -eq 'on') {
  Set-MpPreference -DisableRealtimeMonitoring $false -DisableBehaviorMonitoring $false -DisableIOAVProtection $false -DisableScriptScanning $false -MAPSReporting Advanced -SubmitSamplesConsent NeverSend -CloudBlockLevel High
  Get-MpPreference | % ExclusionPath | ? { $_ } | % { Remove-MpPreference -ExclusionPath $_ }
  $rules='01443614-cd74-433a-b99e-2ecdc07bfc25','d1e49aac-8f56-4280-b9ba-993a6d77406c','5beb7efe-fd9a-4556-801d-275e5ffc04cc'
  Add-MpPreference -AttackSurfaceReductionRules_Ids $rules -AttackSurfaceReductionRules_Actions (@('AuditMode')*$rules.Count)
  Start-Sleep 5
} else { Set-MpPreference -DisableRealtimeMonitoring $true }
Get-MpComputerStatus | select RealTimeProtectionEnabled,BehaviorMonitorEnabled,AMProductVersion | fl

if ((Get-MpComputerStatus).RealTimeProtectionEnabled -ne ($Mode -eq 'on')) { throw 'Defender is not in the wanted state' }
