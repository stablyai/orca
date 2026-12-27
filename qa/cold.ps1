$ErrorActionPreference = 'Continue'
Set-MpPreference -DisableRealtimeMonitoring $false
Set-MpPreference -DisableArchiveScanning $false
$p = Get-MpPreference
foreach ($x in $p.ExclusionPath) { Remove-MpPreference -ExclusionPath $x }
foreach ($x in $p.ExclusionProcess) { Remove-MpPreference -ExclusionProcess $x }
foreach ($x in $p.ExclusionExtension) { Remove-MpPreference -ExclusionExtension $x }
Start-Sleep 5
$s = Get-MpComputerStatus
"defender: service $($s.AMServiceEnabled) realtime $($s.RealTimeProtectionEnabled) onaccess $($s.OnAccessProtectionEnabled) exclusions left $(@((Get-MpPreference).ExclusionPath | Where-Object { $_ }).Count)"
"create vdisk file=C:\qacold.vhdx maximum=12000 type=expandable`nselect vdisk file=C:\qacold.vhdx`nattach vdisk`ncreate partition primary`nformat fs=ntfs quick`nassign letter=Q" | Set-Content C:\mk.txt
diskpart /s C:\mk.txt | Out-Null
node qa/cold.mjs make
foreach ($step in 'look none', 'look one', 'look twenty', 'look hundred', 'look held', 'delete main', 'delete fixed', 'delete main', 'delete fixed') {
  "select vdisk file=C:\qacold.vhdx`ndetach vdisk" | Set-Content C:\off.txt; diskpart /s C:\off.txt | Out-Null
  Start-Sleep 2
  "select vdisk file=C:\qacold.vhdx`nattach vdisk" | Set-Content C:\on.txt; diskpart /s C:\on.txt | Out-Null
  Start-Sleep 3
  if (-not (Test-Path Q:\)) { "select vdisk file=C:\qacold.vhdx`nselect partition 1`nassign letter=Q" | Set-Content C:\as.txt; diskpart /s C:\as.txt | Out-Null; Start-Sleep 2 }
  node qa/cold.mjs $step.Split(' ')
}
$s = Get-MpComputerStatus; "defender at the end: realtime $($s.RealTimeProtectionEnabled)"
