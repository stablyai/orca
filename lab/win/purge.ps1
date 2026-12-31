# LAB ONLY: empties the file cache (standby list), the nearest thing to a restart for disk reads.
if (-not $env:GITHUB_ACTIONS) { exit 9 }
Add-Type @'
using System; using System.Runtime.InteropServices;
public static class P {
  [DllImport("ntdll.dll")] static extern int NtSetSystemInformation(int c, ref int v, int n);
  [DllImport("advapi32.dll", SetLastError=true)] static extern bool OpenProcessToken(IntPtr p, uint a, out IntPtr t);
  [DllImport("advapi32.dll", SetLastError=true)] static extern bool LookupPrivilegeValue(string s, string n, out long l);
  [StructLayout(LayoutKind.Sequential, Pack=4)] struct TP { public int n; public long l; public int a; }
  [DllImport("advapi32.dll", SetLastError=true)] static extern bool AdjustTokenPrivileges(IntPtr t, bool d, ref TP n, int l, IntPtr p, IntPtr r);
  public static int Run() {
    IntPtr t; OpenProcessToken(System.Diagnostics.Process.GetCurrentProcess().Handle, 0x28, out t);
    var tp = new TP { n = 1, a = 2 }; LookupPrivilegeValue(null, "SeProfileSingleProcessPrivilege", out tp.l); AdjustTokenPrivileges(t, false, ref tp, 0, IntPtr.Zero, IntPtr.Zero);
    int v = 3; int r = NtSetSystemInformation(80, ref v, 4); if (r != 0) return r; v = 4; return NtSetSystemInformation(80, ref v, 4);
  }
}
'@
$r=[P]::Run(); if ($r -ne 0) { throw "purge 0x$('{0:x}' -f $r)" }; 'purged'
