param([string]$mode,[string]$tag,[string]$after,[string]$pids)
Add-Type -TypeDefinition 'using System;using System.Runtime.InteropServices;public static class Nt{[DllImport("ntdll.dll")]public static extern int NtSuspendProcess(IntPtr h);[DllImport("ntdll.dll")]public static extern int NtResumeProcess(IntPtr h);}'
$since=[DateTime]::Parse($after).ToUniversalTime()
$found=@(Get-CimInstance Win32_Process | ? { $_.CommandLine -like '*--launch-nonce*' -and $_.CommandLine -like "*$tag*" -and $_.CreationDate.ToUniversalTime() -ge $since })
foreach($p in $found){ $h=(Get-Process -Id $p.ProcessId).Handle
  $r= if($mode -eq 'freeze'){[Nt]::NtSuspendProcess($h)}elseif($mode -eq 'thaw'){[Nt]::NtResumeProcess($h)}else{'-'}
  $t=(Get-Process -Id $p.ProcessId).Threads; $s=@($t | ? { $_.ThreadState -eq 'Wait' -and $_.WaitReason -eq 'Suspended' }).Count
  "{0} pid {1} started {2} result {3}, threads suspended {4} of {5}, at {6} | {7}" -f $mode,$p.ProcessId,$p.CreationDate.ToUniversalTime().ToString('HH:mm:ss.fff'),$r,$s,$t.Count,[DateTime]::UtcNow.ToString('HH:mm:ss.fff'),$p.CommandLine.Substring(0,[Math]::Min(300,$p.CommandLine.Length)) }
"$mode found $($found.Count)"
