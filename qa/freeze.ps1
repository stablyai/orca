param([string]$mode,[string]$tag,[string]$after,[string]$trigger)
Add-Type -TypeDefinition 'using System;using System.Runtime.InteropServices;public static class Nt{[DllImport("ntdll.dll")]public static extern int NtSuspendProcess(IntPtr h);[DllImport("ntdll.dll")]public static extern int NtResumeProcess(IntPtr h);}'
$since=[DateTime]::Parse($after).ToUniversalTime()
$found=@(Get-CimInstance Win32_Process | ? { $_.CommandLine -like '*--launch-nonce*' -and $_.CommandLine -like "*$tag*" -and $_.CreationDate.ToUniversalTime() -ge $since })
# await: everything is ready, the process is suspended within milliseconds of the trigger file
if($mode -eq 'await'){ $keep=@($found | % { Get-Process -Id $_.ProcessId }); $hs=@($keep | % { $_.Handle }); Set-Content "$trigger.ready" $found.Count; $end=(Get-Date).AddSeconds(150); while(-not (Test-Path $trigger) -and (Get-Date) -lt $end){ [Threading.Thread]::Sleep(3) }; if(-not (Test-Path $trigger)){ 'await never triggered'; exit 0 }; $rs=@($hs | % { [Nt]::NtSuspendProcess($_) }); Set-Content "$trigger.done" ($rs -join ','); "await suspended {0} result {1} at {2}" -f $hs.Count,($rs -join ','),[DateTime]::UtcNow.ToString('HH:mm:ss.fff'); [GC]::KeepAlive($keep); $mode='look' }
foreach($p in $found){ $h=(Get-Process -Id $p.ProcessId).Handle
  $r= if($mode -eq 'freeze'){[Nt]::NtSuspendProcess($h)}elseif($mode -eq 'thaw'){[Nt]::NtResumeProcess($h)}else{'-'}
  $t=(Get-Process -Id $p.ProcessId).Threads; $s=@($t | ? { $_.ThreadState -eq 'Wait' -and $_.WaitReason -eq 'Suspended' }).Count
  "{0} pid {1} started {2} result {3}, threads suspended {4} of {5}, at {6} | {7}" -f $mode,$p.ProcessId,$p.CreationDate.ToUniversalTime().ToString('HH:mm:ss.fff'),$r,$s,$t.Count,[DateTime]::UtcNow.ToString('HH:mm:ss.fff'),$p.CommandLine.Substring(0,[Math]::Min(300,$p.CommandLine.Length)) }
"$mode found $($found.Count)"
