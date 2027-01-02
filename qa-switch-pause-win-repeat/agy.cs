using System;
using System.IO;
using System.Diagnostics;
using System.Text;

class Agy {
  static string Quote(string arg) {
    if (arg.Length > 0 && arg.IndexOfAny(new[] { ' ', '\t', '\n', '\v', '"' }) == -1) return arg;
    var sb = new StringBuilder();
    sb.Append('"');
    for (int i = 0; i < arg.Length; i++) {
      int bs = 0;
      while (i < arg.Length && arg[i] == '\\') { bs++; i++; }
      if (i == arg.Length) {
        sb.Append('\\', bs * 2);
        break;
      } else if (arg[i] == '"') {
        sb.Append('\\', bs * 2 + 1);
        sb.Append('"');
      } else {
        sb.Append('\\', bs);
        sb.Append(arg[i]);
      }
    }
    sb.Append('"');
    return sb.ToString();
  }

  static int Main(string[] args) {
    var me = Process.GetCurrentProcess();
    var path = me.MainModule.FileName;
    var dir = Path.GetDirectoryName(path);
    var sb = new StringBuilder();
    sb.Append(Quote(Path.Combine(dir, "agy.mjs")));
    foreach (var a in args) { sb.Append(' '); sb.Append(Quote(a)); }
    var start = new ProcessStartInfo(Path.Combine(dir, "run-agy.exe"), sb.ToString());
    start.UseShellExecute = false;
    start.EnvironmentVariables.Remove("NODE_OPTIONS");
    start.EnvironmentVariables["QA_AGY_EXE"] = path;
    start.EnvironmentVariables["QA_AGY_PID"] = me.Id.ToString();
    start.EnvironmentVariables["QA_AGY_DIR"] = dir;
    using (var p = Process.Start(start)) {
      p.WaitForExit();
      return p.ExitCode;
    }
  }
}
