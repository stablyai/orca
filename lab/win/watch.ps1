# LAB ONLY: logs every top-level window shown in this session, however short, with its process chain.
param([string]$Out,[string]$Stop)
Add-Type -TypeDefinition @'
using System; using System.Text; using System.IO; using System.Collections.Generic; using System.Runtime.InteropServices;
public static class Watch {
  delegate void Proc(IntPtr h, uint ev, IntPtr hwnd, int obj, int child, uint tid, uint t);
  [DllImport("user32.dll")] static extern IntPtr SetWinEventHook(uint a, uint b, IntPtr m, Proc p, uint pid, uint tid, uint f);
  [DllImport("user32.dll")] static extern bool PeekMessage(out MSG m, IntPtr h, uint a, uint b, uint r);
  [DllImport("user32.dll")] static extern bool TranslateMessage(ref MSG m);
  [DllImport("user32.dll")] static extern IntPtr DispatchMessage(ref MSG m);
  [DllImport("user32.dll")] static extern uint MsgWaitForMultipleObjects(uint n, IntPtr h, bool all, uint ms, uint mask);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr h, uint f);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("kernel32.dll")] static extern IntPtr CreateToolhelp32Snapshot(uint f, uint pid);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, EntryPoint="Process32FirstW")] static extern bool First(IntPtr s, ref PE e);
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode, EntryPoint="Process32NextW")] static extern bool Next(IntPtr s, ref PE e);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  [StructLayout(LayoutKind.Sequential)] struct MSG { public IntPtr h; public uint m; public IntPtr w; public IntPtr l; public uint t; public int x; public int y; }
  [StructLayout(LayoutKind.Sequential)] struct RECT { public int l, t, r, b; }
  [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)] struct PE { public uint size, usage, pid; public IntPtr heap; public uint mod, threads, ppid; public int pri; public uint flags; [MarshalAs(UnmanagedType.ByValTStr, SizeConst=260)] public string exe; }
  static StreamWriter w; static Proc keep = On;
  static string Q(string s) { var b = new StringBuilder("\""); foreach (char c in s) { if (c=='"'||c=='\\') b.Append('\\').Append(c); else if (c<32) b.Append(' '); else b.Append(c); } return b.Append('"').ToString(); }
  static string Chain(uint pid) {
    var names = new Dictionary<uint,string>(); var up = new Dictionary<uint,uint>();
    IntPtr s = CreateToolhelp32Snapshot(2, 0); var e = new PE(); e.size = (uint)Marshal.SizeOf(typeof(PE));
    for (bool ok = First(s, ref e); ok; ok = Next(s, ref e)) { names[e.pid] = e.exe; up[e.pid] = e.ppid; } CloseHandle(s);
    var o = new List<string>(); for (int i = 0; i < 8 && names.ContainsKey(pid); i++) { o.Add(names[pid] + ":" + pid); if (up[pid] == pid) break; pid = up[pid]; }
    return string.Join(" < ", o);
  }
  static void On(IntPtr h, uint ev, IntPtr hwnd, int obj, int child, uint tid, uint t) {
    if (obj != 0 || child != 0 || hwnd == IntPtr.Zero || GetAncestor(hwnd, 2) != hwnd) return;
    uint pid; GetWindowThreadProcessId(hwnd, out pid); RECT r; GetWindowRect(hwnd, out r);
    var c = new StringBuilder(256); GetClassName(hwnd, c, 256); var x = new StringBuilder(256); GetWindowText(hwnd, x, 256);
    w.WriteLine("{\"ts\":" + DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() + ",\"pid\":" + pid + ",\"visible\":" + (IsWindowVisible(hwnd) ? "true" : "false") + ",\"w\":" + (r.r-r.l) + ",\"h\":" + (r.b-r.t) + ",\"x\":" + r.l + ",\"class\":" + Q(c.ToString()) + ",\"title\":" + Q(x.ToString()) + ",\"chain\":" + Q(Chain(pid)) + "}"); w.Flush();
  }
  public static void Run(string path, string stop) {
    w = new StreamWriter(new FileStream(path, FileMode.Create, FileAccess.Write, FileShare.ReadWrite));
    if (SetWinEventHook(0x8002, 0x8002, IntPtr.Zero, keep, 0, 0, 0) == IntPtr.Zero) throw new Exception("no hook");
    w.WriteLine("{\"ready\":true}"); w.Flush(); MSG m;
    while (!File.Exists(stop)) { MsgWaitForMultipleObjects(0, IntPtr.Zero, false, 200, 0x4FF); while (PeekMessage(out m, IntPtr.Zero, 0, 0, 1)) { TranslateMessage(ref m); DispatchMessage(ref m); } }
  }
}
'@
[Watch]::Run($Out,$Stop)
