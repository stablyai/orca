# LAB ONLY. Every 15 s: free memory and the resident size of each Orca process, to see when Windows takes pages away.
param([string]$Out)
$ErrorActionPreference='Continue'
Get-MMAgent | Out-String | Out-File "$Out.agent.txt" -Encoding utf8
while ($true) {
  $o = Get-CimInstance Win32_PerfRawData_PerfOS_Memory
  $p = Get-Process | ? { $_.Name -match '^(orca|openconsole|MsMpEng|svchost|explorer|node$|Memory Compression)' } | group Name | % { $g=$_; if ($g.Name -match 'orca') { $g.Group | % { ,@($_.Name,$_.Id,[int]($_.WorkingSet64/1MB),[int]($_.PrivateMemorySize64/1MB),"$($_.PriorityClass)") } } else { ,@($g.Name,$g.Count,[int](($g.Group|measure WorkingSet64 -Sum).Sum/1MB),[int](($g.Group|measure PrivateMemorySize64 -Sum).Sum/1MB),'') } }
  @{at=(Get-Date).ToUniversalTime().ToString('HH:mm:ss');free=[int]($o.AvailableBytes/1MB);commit=[int]($o.CommittedBytes/1MB);modified=[int]($o.ModifiedPageListBytes/1MB);standby=[int](($o.StandbyCacheNormalPriorityBytes+$o.StandbyCacheReserveBytes+$o.StandbyCacheCoreBytes)/1MB);zero=[int]($o.FreeAndZeroPageListBytes/1MB);pagesOut=$o.PagesOutputPersec;p=@($p)} | ConvertTo-Json -Compress -Depth 4 | Out-File $Out -Append -Encoding utf8
  Start-Sleep 15
}
