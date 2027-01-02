# holds one process in the last moment of its exit, as its debugger: Windows still lists it although it was ended. Only for a ping that the stand-in agent started
param([int]$Id,[string]$State,[string]$Release)
$p=Get-Process -Id $Id; if($p.ProcessName -ne 'PING'){ Set-Content $State "not a ping: $($p.ProcessName)"; exit 1 }
Add-Type -Namespace Qa -Name Dbg -MemberDefinition @'
[DllImport("kernel32.dll",SetLastError=true)] public static extern bool DebugActiveProcess(int pid);
[DllImport("kernel32.dll",SetLastError=true)] public static extern bool DebugSetProcessKillOnExit(bool kill);
[DllImport("kernel32.dll",SetLastError=true)] public static extern bool WaitForDebugEvent(byte[] e,uint ms);
[DllImport("kernel32.dll",SetLastError=true)] public static extern bool ContinueDebugEvent(int pid,int tid,uint status);
'@
if(-not [Qa.Dbg]::DebugActiveProcess($Id)){ Set-Content $State "attach failed $([Runtime.InteropServices.Marshal]::GetLastWin32Error())"; exit 1 }
[void][Qa.Dbg]::DebugSetProcessKillOnExit($true); Set-Content $State 'attached'; $e=New-Object byte[] 512; $end=(Get-Date).AddMinutes(70)
while((Get-Date) -lt $end){
  if(-not [Qa.Dbg]::WaitForDebugEvent($e,500)){ if(Test-Path $Release){ break }; continue }
  $code=[BitConverter]::ToInt32($e,0); $tid=[BitConverter]::ToInt32($e,8)
  if($code -eq 5){ Set-Content $State 'held'; while(-not (Test-Path $Release) -and (Get-Date) -lt $end){ Start-Sleep -Milliseconds 300 }; [void][Qa.Dbg]::ContinueDebugEvent($Id,$tid,0x10002); Set-Content $State 'released'; exit 0 }
  [void][Qa.Dbg]::ContinueDebugEvent($Id,$tid,$(if($code -eq 1 -and [BitConverter]::ToUInt32($e,16) -ne 2147483651){ 2147549185 } else { 0x10002 })) }
Set-Content $State 'released without exit'
