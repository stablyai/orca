# writes every new wsl.exe with its parent, except those that the test script itself starts
param([string]$out,[int]$mine)
$seen=@{}; $first=$true
while($true){
  $all=Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,Name,CommandLine,CreationDate
  $by=@{}; foreach($p in $all){ $by[[int]$p.ProcessId]=$p }
  foreach($p in $all){ if($p.Name -ne 'wsl.exe' -or $seen["$($p.ProcessId)"]){ continue }; $seen["$($p.ProcessId)"]=1; $q=$p; $own=$false; for($i=0;$i -lt 8 -and $q;$i++){ if($q.Name -match 'electron|Orca'){ break }; if([int]$q.ParentProcessId -eq $mine){ $own=$true }; $q=$by[[int]$q.ParentProcessId] }
    if(-not $own){ $c=[string]$p.CommandLine; "$($p.CreationDate.ToUniversalTime().ToString('HH:mm:ss.fff')) $(if($first){'WAS THERE'}else{'NEW'}) pid $($p.ProcessId) parent $($p.ParentProcessId) $($by[[int]$p.ParentProcessId].Name) | $($c.Substring(0,[Math]::Min(260,$c.Length)))" | Add-Content $out } }
  if($first){ 'ready' | Add-Content $out }; $first=$false; Start-Sleep -Milliseconds 250 }
