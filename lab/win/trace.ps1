# LAB ONLY, disposable CI machine. start: record process starts, file opens and reads, and Defender scans. stop: print what overlapped [From, To] (Unix ms).
param([string]$Mode,[string]$Dir,[int]$Seconds=45,[double]$From,[double]$To)
if (-not $env:GITHUB_ACTIONS) { exit 9 }
$ErrorActionPreference='Stop'
$k="$Dir\kernel.etl"; $m="$Dir\defender.etl"
if ($Mode -eq 'defender') { New-MpPerformanceRecording -RecordTo $m -Seconds $Seconds; exit }
if ($Mode -eq 'start') {
  @('{22FB2CD6-0E7B-422B-A0C7-2FAD1FD0E716} 0x50 0xff','{EDD08927-9CC4-4E65-B970-C2560FB5C289} 0x1d0 0xff') | Set-Content "$Dir\providers.txt" -Encoding ascii
  $r = logman start labk -ets -o $k -pf "$Dir\providers.txt" -bs 1024 -nb 128 512 -ct perf
  if ($LASTEXITCODE) { throw "logman $r" }
  exit
}
if ($Mode -eq 'end') { $r = logman stop labk -ets; if ($LASTEXITCODE) { throw "logman $r" }; exit }
Add-Type -ReferencedAssemblies System.Core,System.Xml -TypeDefinition @'
using System; using System.Collections.Generic; using System.Diagnostics.Eventing.Reader; using System.Linq; using System.Xml;
public static class Lab {
  static Dictionary<string,Dictionary<string,int>> names = new Dictionary<string,Dictionary<string,int>>();
  static object F(EventRecord e, string n) {
    var key = e.ProviderName + e.Id + "." + e.Version; Dictionary<string,int> d;
    if (!names.TryGetValue(key, out d)) {
      d = new Dictionary<string,int>(); var x = new XmlDocument(); x.LoadXml(e.ToXml()); int i = 0;
      foreach (XmlNode y in x.GetElementsByTagName("Data")) { var a = y.Attributes["Name"]; if (a != null) d[a.Value] = i; i++; }
      names[key] = d; Console.WriteLine("FIELDS " + key + " " + string.Join(",", d.Keys));
    }
    int at; return d.TryGetValue(n, out at) && at < e.Properties.Count ? e.Properties[at].Value : null;
  }
  static double Ms(DateTime t) { return (t.ToUniversalTime() - new DateTime(1970,1,1,0,0,0,DateTimeKind.Utc)).TotalMilliseconds; }
  class Open { public double at; public int pid; public string file; }
  public static void Run(string path, double from, double to) {
    var file = new Dictionary<string,string>(); var open = new Dictionary<string,Open>(); var who = new Dictionary<int,string>();
    foreach (var p in System.Diagnostics.Process.GetProcesses()) who[p.Id] = p.ProcessName;
    var procs = new List<string>(); var images = new List<string>(); var slow = new List<KeyValuePair<double,string>>();
    var reads = new Dictionary<string,double[]>(); long n = 0; var secs = new Dictionary<string,double>();
    using (var r = new EventLogReader(new EventLogQuery(path, PathType.FilePath) { ReverseDirection = false }))
    for (EventRecord e = r.ReadEvent(); e != null; e = r.ReadEvent()) using (e) {
      n++; double t = Ms(e.TimeCreated.Value); int pid = e.ProcessId ?? 0; bool inside = t >= from && t <= to;
      if (e.ProviderName.EndsWith("Kernel-Process")) {
        if (e.Id == 1 || e.Id == 2) {
          int p = Convert.ToInt32(F(e, "ProcessID")); var img = Convert.ToString(F(e, "ImageName"));
          if (e.Id == 1) { who[p] = img.Split('\\').Last(); procs.Add(string.Format("{0:0.0} start {1} {2} parent {3}", t - from, p, img, F(e, "ParentProcessID"))); }
          else if (inside) procs.Add(string.Format("{0:0.0} stop {1} {2}", t - from, p, img));
        } else if (e.Id == 5 && inside) images.Add(string.Format("{0:0.0}|{1}|{2}", t - from, Convert.ToInt32(F(e, "ProcessID")), F(e, "ImageName")));
        continue;
      }
      if (e.Id == 12 || e.Id == 30) {
        var f = Convert.ToString(F(e, "FileName")); file[Convert.ToString(F(e, "FileObject"))] = f;
        open[Convert.ToString(F(e, "Irp"))] = new Open { at = t, pid = pid, file = f };
      } else if (e.Id == 24) {
        var irp = Convert.ToString(F(e, "Irp")); Open o;
        if (open.TryGetValue(irp, out o)) { open.Remove(irp); if (t >= from && o.at <= to && t - o.at >= 5) slow.Add(new KeyValuePair<double,string>(t - o.at, string.Format("{0:0.0}|{1}|{2}", o.at - from, o.pid, o.file))); }
      } else if (e.Id == 15 && inside) {
        string f; if (!file.TryGetValue(Convert.ToString(F(e, "FileObject")), out f)) f = "?";
        var key = pid + "|" + f; double[] a; if (!reads.TryGetValue(key, out a)) reads[key] = a = new double[] { 0, 0, t - from, 0 };
        a[0] += Convert.ToDouble(F(e, "IOSize")); { var bk = pid + "|" + (int)((t - from) / 1000); double bv; secs.TryGetValue(bk, out bv); secs[bk] = bv + Convert.ToDouble(F(e, "IOSize")); } a[1]++; a[3] = t - from;
      }
    }
    Func<string,string> name = (s) => { int p; string w; return int.TryParse(s, out p) && who.TryGetValue(p, out w) ? w + ":" + s : s; };
    Console.WriteLine("EVENTS " + n);
    foreach (var p in procs) Console.WriteLine("PROCESS " + p);
    foreach (var i in images.Select(x => x.Split('|')).GroupBy(x => x[1])) Console.WriteLine("IMAGES " + name(i.Key) + " first " + i.First()[0] + " last " + i.Last()[0] + " " + string.Join(" ", i.Select(x => x[0] + "=" + x[2].Split('\\').Last())));
    foreach (var s in slow.OrderByDescending(x => x.Key).Take(80)) { var x = s.Value.Split('|'); Console.WriteLine(string.Format("OPEN {0:0.0} ms at {1} by {2} {3}", s.Key, x[0], name(x[1]), x[2])); }
    foreach (var a in reads.GroupBy(x => x.Key.Split('|')[0]).OrderByDescending(g => g.Sum(x => x.Value[0])).Take(12)) Console.WriteLine(string.Format("READ TOTAL {0} {1:0} KB", name(a.Key), a.Sum(x => x.Value[0]) / 1024));
    foreach (var g in secs.GroupBy(x => x.Key.Split('|')[0]).OrderByDescending(g => g.Sum(x => x.Value)).Take(8)) Console.WriteLine("PER SECOND MB " + name(g.Key) + " " + string.Join(" ", g.OrderBy(x => int.Parse(x.Key.Split('|')[1])).Select(x => x.Key.Split('|')[1] + ":" + (x.Value / 1048576).ToString("0"))));
    foreach (var g in reads.GroupBy(x => x.Key.Split('|')[0]).OrderByDescending(g => g.Sum(x => x.Value[0])).Take(8)) Console.WriteLine("FILES " + name(g.Key) + " " + g.Count());
    foreach (var g in slow.GroupBy(x => x.Value.Split('|')[1]).OrderByDescending(g => g.Sum(x => x.Key)).Take(12)) Console.WriteLine(string.Format("SLOW OPENS {0} {1} opens {2:0} ms together", name(g.Key), g.Count(), g.Sum(x => x.Key)));
    foreach (var a in reads.OrderByDescending(x => x.Value[0]).Take(90)) { var x = a.Key.Split('|'); Console.WriteLine(string.Format("READ {0} {1:0} KB in {2} from {3:0.0} to {4:0.0} {5}", name(x[0]), a.Value[0] / 1024, a.Value[1], a.Value[2], a.Value[3], x[1])); }
  }
}
'@
[Lab]::Run($k,$From,$To)
$origin=[DateTime]::new(1970,1,1,0,0,0,[DateTimeKind]::Utc)
if (-not (Test-Path $m)) { 'SCANS not recorded'; exit 0 }
$all=@((Get-MpPerformanceReport -Path $m -TopScans 5000).TopScans)
"SCANS $($all.Count) in the whole recording"
if ($all.Count) { "SCAN FIELDS $(($all[0].PSObject.Properties.Name) -join ',') start kind $($all[0].StartTime.Kind)" }
$all | % { $s=($_.StartTime.ToUniversalTime()-$origin).TotalMilliseconds-$From; $d=$_.Duration.TotalMilliseconds; [pscustomobject]@{s=$s;d=$d;x=$_} } |
  ? { $_.s+$_.d -ge 0 -and $_.s -le $To-$From -and $_.d -ge 1 } | sort s |
  % { 'SCAN at {0:0.0} took {1:0.0} ms {2} reason {3} skip {4} by {5} : {6}' -f $_.s,$_.d,$_.x.ScanType,$_.x.Reason,$_.x.SkipReason,$_.x.ProcessPath,$_.x.Path }
