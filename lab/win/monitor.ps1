# LAB ONLY, disposable CI machine. Each minute one JSON line of what the machine has left and who holds it.
param([string]$Out, [string]$Tag)
if (-not $env:GITHUB_ACTIONS) { exit 9 }
$ErrorActionPreference = 'SilentlyContinue'; $n = 0
function Size($d) { if (Test-Path $d) { [math]::Round((Get-ChildItem $d -Recurse -Force -File | Measure-Object Length -Sum).Sum / 1MB) } else { 0 } }
while ($true) {
  $t = Get-Date; $os = Get-CimInstance Win32_OperatingSystem; $m = Get-CimInstance Win32_PerfRawData_PerfOS_Memory; $pf = Get-CimInstance Win32_PageFileUsage; $ps = Get-Process
  $groups = [ordered]@{}
  $ps | Group-Object { if ($_.Name -like 'orca-runtime*') { 'orca-runtime' } else { $_.Name } } | ForEach-Object { [pscustomobject]@{ n = $_.Name; c = $_.Count; mb = [math]::Round(($_.Group | Measure-Object PrivateMemorySize64 -Sum).Sum / 1MB); h = ($_.Group | Measure-Object HandleCount -Sum).Sum } } | Sort-Object mb -Descending | Select-Object -First 22 | ForEach-Object { $groups[$_.n] = @($_.c, $_.mb, $_.h) }
  $r = [ordered]@{ tag = $Tag; at = $t.ToUniversalTime().ToString('s'); up = [math]::Round(($t - $os.LastBootUpTime).TotalMinutes); freeMb = [math]::Round($os.FreePhysicalMemory / 1KB); commitMb = [math]::Round($m.CommittedBytes / 1MB); limitMb = [math]::Round($m.CommitLimit / 1MB); pagedPoolMb = [math]::Round($m.PoolPagedBytes / 1MB); nonpagedMb = [math]::Round($m.PoolNonpagedBytes / 1MB); pageFile = @($pf | ForEach-Object { "$($_.Name) $($_.CurrentUsage)/$($_.AllocatedBaseSize)" }); diskMb = @(Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' | ForEach-Object { "$($_.DeviceID) $([math]::Round($_.FreeSpace / 1MB))" }); procs = $ps.Count; handles = ($ps | Measure-Object HandleCount -Sum).Sum; threads = ($ps | ForEach-Object { $_.Threads.Count } | Measure-Object -Sum).Sum; cpu = (Get-CimInstance Win32_Processor | Measure-Object LoadPercentage -Average).Average; tcp = @(Get-NetTCPConnection).Count; by = $groups }
  if ($n % 10 -eq 0) { $r.foldersMb = [ordered]@{ orcaLocal = (Size "$env:LOCALAPPDATA\Orca"); lab = (Size 'C:\wd3'); temp = (Size $env:TEMP); wer = (Size "$env:ProgramData\Microsoft\Windows\WER"); defender = (Size "$env:ProgramData\Microsoft\Windows Defender"); logs = (Size 'C:\Windows\System32\winevt\Logs'); profiles = @(Get-ChildItem "$env:LOCALAPPDATA\Orca\daemon-host-profiles" -Directory).Count }
    $r.system = @(Get-WinEvent -FilterHashtable @{ LogName = 'System'; Level = 1, 2, 3; StartTime = $t.AddMinutes(-10) } -MaxEvents 8 | ForEach-Object { $x = "$($_.ProviderName) $($_.Id) $(($_.Message -split "`n")[0])"; $x.Substring(0, [math]::Min(120, $x.Length)) }) }
  $line = $r | ConvertTo-Json -Compress -Depth 5; Add-Content -Path $Out -Value $line -Encoding utf8; Write-Output "MACHINE $line"
  $n++; $left = 60 - ((Get-Date) - $t).TotalSeconds; if ($left -gt 0) { Start-Sleep -Milliseconds ([int]($left * 1000)) }
}
