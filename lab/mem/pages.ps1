# LAB ONLY. Resident pages of the given processes: private ones summed, shared ones of a file counted once per file page.
param([string]$Pids)
$ErrorActionPreference='Stop'
Add-Type -TypeDefinition @'
using System; using System.Collections.Generic; using System.Runtime.InteropServices; using System.Text; using System.Diagnostics;
public static class Pages {
  [DllImport("kernel32.dll",SetLastError=true)] static extern IntPtr OpenProcess(uint a,bool b,int p);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  [DllImport("psapi.dll",SetLastError=true)] static extern bool QueryWorkingSet(IntPtr h,IntPtr b,int n);
  [DllImport("psapi.dll",CharSet=CharSet.Unicode)] static extern int GetMappedFileNameW(IntPtr h,IntPtr a,StringBuilder s,int n);
  [StructLayout(LayoutKind.Sequential)] struct MBI { public ulong Base; public ulong Alloc; public uint AProt; public uint pad; public ulong Size; public uint State; public uint Prot; public uint Type; public uint pad2; }
  [DllImport("kernel32.dll")] static extern IntPtr VirtualQueryEx(IntPtr h,IntPtr a,out MBI m,IntPtr n);
  [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern IntPtr CreateFileW(string f,uint a,uint s,IntPtr x,uint d,uint g,IntPtr t);
  [StructLayout(LayoutKind.Sequential)] struct FI { public uint A; public long c,a,w; public uint Vol,SH,SL,Links,IH,IL; }
  [DllImport("kernel32.dll")] static extern bool GetFileInformationByHandle(IntPtr h,out FI i);
  static Dictionary<string,string> ids=new Dictionary<string,string>();
  // Two names of one file share their pages, so a page belongs to the file and not to its name.
  static string Id(string n){ string r; if(ids.TryGetValue(n,out r)) return r; r=n; IntPtr f=CreateFileW("\\\\?\\GLOBALROOT"+n,0,7,IntPtr.Zero,3,0x02000000,IntPtr.Zero);
    if(f!=new IntPtr(-1)){ FI i; if(GetFileInformationByHandle(f,out i)) r=i.Vol+":"+i.IH+":"+i.IL; CloseHandle(f);} ids[n]=r; return r; }
  public static string Run(int[] pids){
    var once=new HashSet<string>(); var files=new Dictionary<string,double>(); var outp=new StringBuilder("{\"procs\":["); double anon=0; bool first=true;
    foreach(int pid in pids){ IntPtr h=OpenProcess(0x0410,false,pid); if(h==IntPtr.Zero) throw new Exception("open "+pid+" "+Marshal.GetLastWin32Error());
      int cap=1<<22; IntPtr b=IntPtr.Zero; for(;;){ b=Marshal.AllocHGlobal(cap); if(QueryWorkingSet(h,b,cap)) break; int e=Marshal.GetLastWin32Error(); Marshal.FreeHGlobal(b); if(e!=24) throw new Exception("ws "+pid+" "+e); cap*=2; }
      long n=Marshal.ReadInt64(b); var pages=new ulong[n]; for(long i=0;i<n;i++) pages[i]=(ulong)Marshal.ReadInt64(new IntPtr(b.ToInt64()+8+8*i)); Marshal.FreeHGlobal(b); Array.Sort(pages);
      long priv=0,shared=0; MBI m=new MBI(); ulong end=0; string name=null,id=null; 
      foreach(ulong p in pages){ if(((p>>8)&1)==0){priv++;continue;} shared++; ulong va=p&~0xFFFUL;
        if(va>=end){ if(VirtualQueryEx(h,new IntPtr((long)va),out m,new IntPtr(Marshal.SizeOf(typeof(MBI))))==IntPtr.Zero){ m.Type=0; end=va+4096; } else end=m.Base+m.Size;
          name=null; id=null; if(m.Type==0x1000000||m.Type==0x40000){ var s=new StringBuilder(1024); if(GetMappedFileNameW(h,new IntPtr((long)va),s,1024)>0){ name=s.ToString(); id=Id(name)+(m.Type==0x1000000?"i":"m"); } } }
        if(id==null){ ulong c=(p>>5)&7; anon+=1.0/Math.Max(1,(double)c); continue; }
        if(once.Add(id+((va-m.Alloc)>>12).ToString("x"))){ string k=(m.Type==0x1000000?"i ":"m ")+name; double q; files.TryGetValue(k,out q); files[k]=q+1; } }
      CloseHandle(h); using(var x=Process.GetProcessById(pid)) outp.Append(first?"":",").Append("{\"pid\":"+pid+",\"priv\":"+priv+",\"shared\":"+shared+",\"commit\":"+x.PrivateMemorySize64/4096+",\"handles\":"+x.HandleCount+"}"); first=false; }
    outp.Append("],\"anon\":"+anon.ToString("0",System.Globalization.CultureInfo.InvariantCulture)+",\"files\":["); first=true;
    foreach(var f in files){ outp.Append(first?"":",").Append("[\""+f.Key.Replace("\\","/")+"\","+f.Value+"]"); first=false; }
    return outp.Append("]}").ToString(); }
}
'@
[Diagnostics.Process]::EnterDebugMode()
[Pages]::Run(@($Pids -split ',' | % { [int]$_ }))
