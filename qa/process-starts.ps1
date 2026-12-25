param([string]$mode,[string]$from,[string]$out)
if($mode -eq 'on'){
  auditpol /set /subcategory:"{0CCE922B-69AE-11D9-BED3-505054503030}" /success:enable
  $k='HKLM:\Software\Microsoft\Windows\CurrentVersion\Policies\System\Audit'; New-Item $k -Force | Out-Null; Set-ItemProperty $k ProcessCreationIncludeCmdLine_Enabled 1 -Type DWord
  wevtutil sl Security /ms:268435456; "recording process starts"; exit 0 }
$n=0; $cmd=@{}; Get-CimInstance Win32_Process | % { $cmd[[int64]$_.ProcessId]=$_.CommandLine }; $rows=New-Object System.Collections.Generic.List[string]
Get-WinEvent -FilterHashtable @{LogName='Security';Id=4688;StartTime=[DateTime]::Parse($from).ToLocalTime()} -Oldest | % {
  $d=@{}; ([xml]$_.ToXml()).Event.EventData.Data | % { $d[$_.Name]=$_.'#text' }; $id=[Convert]::ToInt64($d.NewProcessId,16); $pp=[Convert]::ToInt64($d.ProcessId,16); $n++
  $cmd[$id]=$d.CommandLine; $name=Split-Path $d.NewProcessName -Leaf
  $rows.Add(("{0} {1} pid {2} | {3} | parent {4} {5} | {6}" -f $_.TimeCreated.ToUniversalTime().ToString('HH:mm:ss.fff'),$name,$id,(($d.CommandLine -replace '\s+',' ')+(' '*1)).Substring(0,[Math]::Min(900,(($d.CommandLine -replace '\s+',' ')+' ').Length)),$pp,(Split-Path ($d.ParentProcessName+'x') -Leaf).TrimEnd('x'),(($cmd[$pp] -replace '\s+',' ')+' ').Substring(0,[Math]::Min(400,(($cmd[$pp] -replace '\s+',' ')+' ').Length)))) }
$rows | Out-File -Encoding utf8 "$out\process-starts-all.txt"
$rows | ? { $_ -match '^\S+ wsl(host|relay|service|g)?\.exe ' } | Out-File -Encoding utf8 "$out\process-starts-wsl.txt"
"$n process starts recorded"
