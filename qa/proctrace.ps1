param([string]$out)
# logs every process start with its parent and command line
Register-CimIndicationEvent -ClassName Win32_ProcessStartTrace -SourceIdentifier p | Out-Null
'ready' | Set-Content "$out.ready"
while($true){ $e=Wait-Event -SourceIdentifier p; Remove-Event -EventIdentifier $e.EventIdentifier; $x=$e.SourceEventArgs.NewEvent
 if($x.ProcessName -match 'conhost|git|electron|wslrelay|tasklist'){continue}
 $c=(Get-CimInstance Win32_Process -Filter "ProcessId=$($x.ProcessID)" -EA 0).CommandLine
 "$([DateTime]::UtcNow.ToString('HH:mm:ss.fff')) $($x.ProcessName) pid=$($x.ProcessID) parent=$($x.ParentProcessID) $("$c".Substring(0,[Math]::Min(220,"$c".Length)))" | Add-Content $out }
