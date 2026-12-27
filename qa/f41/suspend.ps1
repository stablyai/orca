# reads a process id per line, suspends that process and everything below it, prints what it did
Add-Type -TypeDefinition @'
using System;using System.Collections.Generic;using System.Runtime.InteropServices;
public static class Sus{
[StructLayout(LayoutKind.Sequential,CharSet=CharSet.Unicode)]struct PE{public uint size;public uint usage;public uint pid;public IntPtr heap;public uint mod;public uint threads;public uint parent;public int pri;public uint flags;[MarshalAs(UnmanagedType.ByValTStr,SizeConst=260)]public string exe;}
[DllImport("kernel32.dll")]static extern IntPtr CreateToolhelp32Snapshot(uint f,uint p);
[DllImport("kernel32.dll",CharSet=CharSet.Unicode)]static extern bool Process32FirstW(IntPtr h,ref PE e);
[DllImport("kernel32.dll",CharSet=CharSet.Unicode)]static extern bool Process32NextW(IntPtr h,ref PE e);
[DllImport("kernel32.dll")]static extern IntPtr OpenProcess(uint a,bool i,uint p);
[DllImport("kernel32.dll")]static extern bool CloseHandle(IntPtr h);
[DllImport("ntdll.dll")]static extern int NtSuspendProcess(IntPtr h);
public static string Tree(uint root){var s=CreateToolhelp32Snapshot(2,0);var all=new List<PE>();var e=new PE();e.size=(uint)Marshal.SizeOf(typeof(PE));if(Process32FirstW(s,ref e))do all.Add(e);while(Process32NextW(s,ref e));CloseHandle(s);
var ids=new List<uint>{root};for(int i=0;i<ids.Count;i++)foreach(var p in all)if(p.parent==ids[i]&&!ids.Contains(p.pid))ids.Add(p.pid);
var o="";foreach(var p in all)if(ids.Contains(p.pid)){var h=OpenProcess(0x0800,false,p.pid);o+=p.exe+"="+(h==IntPtr.Zero?-1:NtSuspendProcess(h))+" ";if(h!=IntPtr.Zero)CloseHandle(h);}return o;}}
'@
[Console]::Out.WriteLine('READY');[Console]::Out.Flush()
while($null -ne ($l=[Console]::In.ReadLine())){[Console]::Out.WriteLine("SUSPENDED $l "+[Sus]::Tree([uint32]$l));[Console]::Out.Flush()}
