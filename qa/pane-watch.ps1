param([string]$Out, [int]$Secs = 5)
# every wsl.exe, what runs under it, and the members of each Windows job that its parent process holds
Add-Type -TypeDefinition @'
using System; using System.Collections.Generic; using System.Runtime.InteropServices;
public static class PaneJobs {
  [DllImport("ntdll.dll")] static extern int NtQuerySystemInformation(int c, IntPtr b, int l, out int r);
  [DllImport("kernel32.dll", SetLastError=true)] static extern IntPtr OpenProcess(uint a, bool i, int p);
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool DuplicateHandle(IntPtr sp, IntPtr sh, IntPtr tp, out IntPtr th, uint a, bool i, uint o);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
  [DllImport("kernel32.dll", SetLastError=true)] static extern bool QueryInformationJobObject(IntPtr j, int c, IntPtr b, int l, IntPtr r);
  public static string[] Of(int[] owners) {
    var o = new List<string>(); var seen = new HashSet<string>(); int len = 1 << 22, need; IntPtr buf = Marshal.AllocHGlobal(len);
    while (NtQuerySystemInformation(64, buf, len, out need) == unchecked((int)0xC0000004)) { Marshal.FreeHGlobal(buf); len = Math.Max(len * 2, need + 65536); buf = Marshal.AllocHGlobal(len); }
    long n = Marshal.ReadInt64(buf); var procs = new Dictionary<long, IntPtr>(); foreach (var p in owners) { var h = OpenProcess(0x40, false, p); if (h != IntPtr.Zero) procs[p] = h; else o.Add("owner " + p + " not opened, error " + Marshal.GetLastWin32Error()); }
    for (long i = 0; i < n; i++) { IntPtr e = new IntPtr(buf.ToInt64() + 16 + i * 40); long pid = Marshal.ReadInt64(e, 8); IntPtr src; if (!procs.TryGetValue(pid, out src)) continue; IntPtr d; if (!DuplicateHandle(src, new IntPtr(Marshal.ReadInt64(e, 16)), GetCurrentProcess(), out d, 0, false, 2)) continue;
      IntPtr l = Marshal.AllocHGlobal(8 + 8 * 256); if (QueryInformationJobObject(d, 3, l, 8 + 8 * 256, IntPtr.Zero)) { int c = Marshal.ReadInt32(l, 4); var m = new List<string>(); for (int k = 0; k < c; k++) m.Add(Marshal.ReadInt64(l, 8 + 8 * k).ToString()); string s = "job held by " + pid + ": " + string.Join(" ", m); if (seen.Add(s)) o.Add(s); } Marshal.FreeHGlobal(l); CloseHandle(d); }
    foreach (var h in procs.Values) CloseHandle(h); Marshal.FreeHGlobal(buf); return o.ToArray(); } }
'@
$last = ''
while ($true) {
  try {
    $all = Get-CimInstance Win32_Process -Property ProcessId, ParentProcessId, Name, CreationDate, CommandLine; $kids = $all | Group-Object ParentProcessId -AsHashTable -AsString; $by = @{}; $all | % { $by[[int]$_.ProcessId] = $_ }
    $line = { param($p, $d) ('  ' * $d) + "$($p.ProcessId) parent $($p.ParentProcessId) $($p.CreationDate.ToUniversalTime().ToString('HH:mm:ss.fff')) $($p.Name)" + $(if ($p.Name -eq 'wsl.exe') { ' ' + ([string]$p.CommandLine -replace '\s+', ' ' -replace '(?i)base64.*', 'base64...').Substring(0, [Math]::Min(140, ([string]$p.CommandLine -replace '\s+', ' ' -replace '(?i)base64.*', 'base64...').Length)) }) }
    $o = New-Object System.Collections.ArrayList; $done = @{}; $owners = @{}
    function Walk($p, $d) { if ($done[[int]$p.ProcessId] -or $d -gt 8) { return }; $done[[int]$p.ProcessId] = 1; [void]$o.Add((& $line $p $d)); foreach ($k in @($kids["$($p.ProcessId)"])) { if ($k) { Walk $k ($d + 1) } } }
    # the test's own wsl.exe calls are left out: they are not under an Orca process
    # after a handover the terminal's first host is gone: such a wsl.exe is kept as "owner gone", and every terminal host and Orca is asked for its jobs
    foreach ($p in $all | ? { $_.Name -match '^(orca.*|electron)\.exe$' }) { $owners[[int]$p.ProcessId] = 1; if ($p.Name -match '^orca-|^orcad') { [void]$o.Add("host $($p.ProcessId) $($p.Name) parent $($p.ParentProcessId) $($p.CreationDate.ToUniversalTime().ToString('HH:mm:ss.fff'))") } }
    foreach ($p in $all | ? { $_.Name -eq 'wsl.exe' }) { $a = $by[[int]$p.ParentProcessId]; if ($a -and $a.CreationDate -gt $p.CreationDate) { $a = $null }
      if (!$a) { [void]$o.Add("owner gone, was $($p.ParentProcessId)"); Walk $p 1 } elseif ($a.Name -notmatch '^(node|powershell|bash|cmd|wsl)\.exe$') { $owners[[int]$a.ProcessId] = 1; [void]$o.Add("owner $($a.ProcessId) $($a.Name)"); Walk $p 1 } }
    if ($owners.Count) { [PaneJobs]::Of([int[]]@($owners.Keys)) | % { [void]$o.Add($_) } }
    $t = $o -join "`r`n"; $at = [DateTime]::UtcNow.ToString('HH:mm:ss.fff'); if ($t -ne $last) { Add-Content -LiteralPath $Out -Encoding utf8 "== $at`r`n$t"; $last = $t } else { Add-Content -LiteralPath $Out -Encoding utf8 "== $at same" }
  } catch { Add-Content -LiteralPath $Out -Encoding utf8 "== ERROR $_" }
  Start-Sleep -Seconds $Secs
}
