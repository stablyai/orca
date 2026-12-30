# Suspends the given processes for some seconds and resumes them, even if a step fails: suspend.ps1 <seconds> <pid,pid>
param([int]$Seconds, [string]$Ids)
Add-Type -Name Nt -Namespace Qa -MemberDefinition '[DllImport("ntdll.dll")] public static extern int NtSuspendProcess(IntPtr h); [DllImport("ntdll.dll")] public static extern int NtResumeProcess(IntPtr h);'
$list = @($Ids -split ',' | ForEach-Object { Get-Process -Id ([int]$_) -ErrorAction SilentlyContinue }); $done = @()
try { foreach ($p in $list) { $r = [Qa.Nt]::NtSuspendProcess($p.Handle); "suspended $($p.Id) $($p.ProcessName) $r $([DateTime]::UtcNow.ToString('HH:mm:ss.fff'))"; $done += $p }; Start-Sleep -Seconds $Seconds }
finally { foreach ($p in $done) { $r = [Qa.Nt]::NtResumeProcess($p.Handle); "resumed $($p.Id) $r $([DateTime]::UtcNow.ToString('HH:mm:ss.fff'))" } }
