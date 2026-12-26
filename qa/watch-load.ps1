param([string]$o)
$cores=[Environment]::ProcessorCount; $end=(Get-Date).AddMinutes(40)
while((Get-Date) -lt $end){
  try {
    $os=Get-CimInstance Win32_OperatingSystem; $cpu=(Get-CimInstance Win32_PerfFormattedData_PerfOS_Processor -Filter "Name='_Total'").PercentProcessorTime
    $all=Get-CimInstance Win32_PerfFormattedData_PerfProc_Process | Where-Object { $_.Name -notin '_Total','Idle' }
    $f={ param($l) ($l | ForEach-Object { "$($_.Name)[$($_.IDProcess)] $([math]::Round($_.PercentProcessorTime/$cores))% $([math]::Round($_.WorkingSet/1MB))MB" }) -join ', ' }
    $step=if(Test-Path "$o\log.txt"){ $l=[string](Get-Content "$o\log.txt" -Tail 1); $l.Substring(0,[math]::Min(110,$l.Length)) }
    $d=(Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' | ForEach-Object { "$($_.DeviceID)$([math]::Round($_.FreeSpace/1GB))GB" }) -join ' '
    [Console]::Out.WriteLine("LOAD $((Get-Date).ToUniversalTime().ToString('HH:mm:ss')) cpu=$cpu% freeMem=$([math]::Round($os.FreePhysicalMemory/1KB))/$([math]::Round($os.TotalVisibleMemorySize/1KB))MB freeCommit=$([math]::Round($os.FreeVirtualMemory/1KB))MB disk=$d procs=$(@($all).Count) | step: $step")
    [Console]::Out.WriteLine("  cpu: $(& $f ($all | Sort-Object PercentProcessorTime -Descending | Select-Object -First 5))")
    [Console]::Out.WriteLine("  mem: $(& $f ($all | Sort-Object WorkingSet -Descending | Select-Object -First 5))")
    [Console]::Out.WriteLine("  vm: $(& $f ($all | Where-Object { $_.Name -match '^vmmem|^vmwp' }))"); [Console]::Out.Flush()
  } catch { [Console]::Out.WriteLine("LOAD error $_"); [Console]::Out.Flush() }
  Start-Sleep 10
}
