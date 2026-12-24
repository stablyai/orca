param([string]$do,[string]$dir,[string]$match='P9Rdr|qastop|\\R:|\\S:')
# kernel file trace: which process opens a path in a distro
$etl="$dir\file.etl"
if($do -eq 'start'){
  auditpol /set /subcategory:"{0CCE922B-69AE-11D9-BED3-505054503030}" /success:enable | Out-Null
  reg add HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System\Audit /v ProcessCreationIncludeCmdLine_Enabled /t REG_DWORD /d 1 /f | Out-Null
  logman stop qafile -ets 2>$null | Out-Null; Remove-Item $etl -EA 0
  logman create trace qafile -p Microsoft-Windows-Kernel-File 0x1090 0xff -o $etl -nb 64 256 -bs 512 -ets | Select-Object -Last 1
}else{
  logman stop qafile -ets | Select-Object -Last 1
  $names=@{}; Get-WinEvent -FilterHashtable @{LogName='Security';Id=4688;StartTime=(Get-Date).AddMinutes(-8)} -EA 0 | % { $x=([xml]$_.ToXml()).Event.EventData.Data; $h=@{}; $x|%{$h[$_.Name]=$_.'#text'}; $id=[Convert]::ToInt64($h.NewProcessId,16); if(-not $names[$id]){$names[$id]="parent=$([Convert]::ToInt64($h.ProcessId,16)) $($_.TimeCreated.ToUniversalTime().ToString('HH:mm:ss.fff')) $($h.NewProcessName) :: $($h.CommandLine)"} }
  Get-Process | % { if(-not $names[[int64]$_.Id]){$names[[int64]$_.Id]="$($_.ProcessName) (older) $($_.Path)"} }
  $n=0; $seen=@{}
  Get-WinEvent -Path $etl -Oldest -EA 0 | % { $n++; $m=($_.Properties|%{"$($_.Value)"}|?{$_ -match '\\'}) -join ' '; if($m -match $match){ $k="$($_.ProcessId)|$m"; if(-not $seen[$k]){ $seen[$k]=1; "$($_.TimeCreated.ToUniversalTime().ToString('HH:mm:ss.fff')) pid=$($_.ProcessId) event=$($_.Id) $m" } } } | Select-Object -First 400 | Tee-Object -Variable rows
  "events read $n"; 'processes'; $rows | % { [regex]::Match($_,'pid=(\d+)').Groups[1].Value } | Sort-Object -Unique | % { "pid=$_ $($names[[int64]$_])" }
  'all processes started'; $names.GetEnumerator() | ? { $_.Value -match '^parent' } | Sort-Object { $_.Value.Substring($_.Value.IndexOf(' ')) } | % { "pid=$($_.Key) $($_.Value)" } | ? { $_ -notmatch '--list --running' } | % { $_.Substring(0,[Math]::Min(300,$_.Length)) }
  Remove-Item $etl -EA 0
}
