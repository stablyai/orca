# real Windows mouse and keyboard input, one command per line on stdin; a GitHub runner only
if(-not $env:GITHUB_ACTIONS){ 'only on a runner'; exit 1 }
Add-Type @'
using System;using System.Text;using System.Threading;using System.Runtime.InteropServices;
public static class N{
[DllImport("user32.dll")]public static extern bool SetProcessDPIAware();
[DllImport("user32.dll")]public static extern bool SetCursorPos(int x,int y);
[DllImport("user32.dll")]static extern void mouse_event(uint f,int x,int y,uint d,UIntPtr e);
[DllImport("user32.dll")]static extern void keybd_event(byte v,byte s,uint f,UIntPtr e);
[DllImport("user32.dll")]static extern short VkKeyScan(char c);
[DllImport("user32.dll")]static extern IntPtr GetForegroundWindow();
[DllImport("user32.dll",CharSet=CharSet.Unicode)]static extern int GetWindowText(IntPtr h,StringBuilder s,int n);
[DllImport("user32.dll")]static extern uint GetWindowThreadProcessId(IntPtr h,out uint p);
public static string Fg(){var h=GetForegroundWindow();var s=new StringBuilder(200);GetWindowText(h,s,200);uint p;GetWindowThreadProcessId(h,out p);return "pid "+p+" \""+s+"\"";}
public static void Click(int x,int y){SetCursorPos(x,y);Thread.Sleep(120);mouse_event(2,0,0,0,UIntPtr.Zero);Thread.Sleep(60);mouse_event(4,0,0,0,UIntPtr.Zero);}
public static void Key(byte v,bool ctrl){if(ctrl)keybd_event(0x11,0,0,UIntPtr.Zero);keybd_event(v,0,0,UIntPtr.Zero);Thread.Sleep(25);keybd_event(v,0,2,UIntPtr.Zero);if(ctrl)keybd_event(0x11,0,2,UIntPtr.Zero);Thread.Sleep(40);}
public static void Type(string t){foreach(var c in t)Key((byte)(VkKeyScan(c)&0xff),false);}
}
'@
[void][N]::SetProcessDPIAware(); Add-Type -AssemblyName System.Windows.Forms,System.Drawing
$b=[System.Windows.Forms.Screen]::PrimaryScreen.Bounds; "ready session=$((Get-Process -Id $PID).SessionId) screen=$($b.Width)x$($b.Height)"
while($null -ne ($l=[Console]::In.ReadLine())){
  $a=$l.Split(' ',2); $r=''
  try{ switch($a[0]){
    'click'{ $x,$y=$a[1].Split(' '); [N]::Click([int]$x,[int]$y) }
    'type'{ [N]::Type($a[1]) }
    'save'{ [N]::Key(0x53,$true) }
    'undo'{ [N]::Key(0x5A,$true) }
    'paste'{ Set-Clipboard -Value $a[1]; [N]::Key(0x56,$true) }
    'find'{ [N]::Key(0x46,$true) }
    'esc'{ [N]::Key(0x1B,$false) }
    'end'{ [N]::Key(0x23,$true) }
    'shot'{ $m=New-Object System.Drawing.Bitmap $b.Width,$b.Height; $g=[System.Drawing.Graphics]::FromImage($m); $g.CopyFromScreen(0,0,0,0,$m.Size); $m.Save($a[1]); $g.Dispose(); $m.Dispose() }
  } }catch{ $r=' ERROR '+$_.Exception.Message }
  Start-Sleep -Milliseconds 200; "$($a[0]) done, foreground $([N]::Fg())$r"
}
