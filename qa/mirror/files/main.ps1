# mirrored networking, measured in a throwaway distro. Started through WMI, so a lost connection doesn't stop it. No Orca app, no --shutdown, nothing inside the other distro, no firewall rule
param([int]$pre=1500,[int]$with=900,[switch]$anyMode,[switch]$short); $logName='main.log'; . "$PSScriptRoot\common.ps1"; $ErrorActionPreference='Stop'; $made=$false; $wrote=$false; $failed=$null; $script:last=@()
function Check { if([IO.File]::Exists("$root\stop")){ throw "STOPPED: $(Get-Content "$root\stop")" }; if((Running) -contains $theirs){ throw 'STOPPED: the other distro runs' }; if(-not (Get-Process -Id $watch -ErrorAction SilentlyContinue)){ throw 'STOPPED: the watcher is gone' } }
# one command in our distro with a limit; the output goes to the log
function InD($user,$cmd,$sec=120){ Check; $f="$root\out-$([guid]::NewGuid().ToString('N')).txt"; $p=Start-Process wsl.exe -ArgumentList "-d $D -u $user --exec bash -c `"$cmd`"" -PassThru -WindowStyle Hidden -RedirectStandardOutput $f -RedirectStandardError "$f.err"; $null=$p.Handle
  if(-not $p.WaitForExit($sec*1000)){ $p.Kill(); Say "LIMIT of $sec s: $cmd" }; Start-Sleep -Milliseconds 200; $script:last=@((Get-Content $f,"$f.err" -ErrorAction SilentlyContinue) -replace "`0",'' | ? { $_ }); Remove-Item $f,"$f.err" -ErrorAction SilentlyContinue; $script:last | % { Say "  $_" }; Check }
function C($mode,$what,$sec=240){ InD 'u' "bash ~/cases.sh $mode $what" $sec }
# keeps our distro up between two commands; ends with the distro
function Hold { Check; $null=Start-Process wsl.exe -ArgumentList "-d $D -u u --exec sleep 3600" -PassThru -WindowStyle Hidden; Start-Sleep 2 }
function WaitVmGone($sec){ $t=Get-Date; while(((Get-Date)-$t).TotalSeconds -lt $sec){ $r=@(Running); if($r -contains $theirs){ throw 'STOPPED: the other distro runs' }; if($r.Count -eq 0 -and (VmGone)){ return [int]((Get-Date)-$t).TotalSeconds }; Start-Sleep 2 }; throw "the WSL VM is still there after $sec s" }
# from Windows: time to connect and to the first answer of the server
function FromWindows($mode,$to=$port,$n=3){ foreach($i in 1..$n){ Check; $w=[Diagnostics.Stopwatch]::StartNew(); $c=New-Object Net.Sockets.TcpClient; $r=''
    try{ $a=$c.BeginConnect('127.0.0.1',$to,$null,$null); if(-not $a.AsyncWaitHandle.WaitOne(40000)){ $r='no connect in 40 s' }else{ $c.EndConnect($a); $con=$w.ElapsedMilliseconds; $s=$c.GetStream(); $s.ReadTimeout=40000; $q=[Text.Encoding]::ASCII.GetBytes("GET / HTTP/1.1`r`nHost: 127.0.0.1`r`nConnection: close`r`n`r`n"); $s.Write($q,0,$q.Length); $b=New-Object byte[] 64; $n=$s.Read($b,0,64); $r="connected after $con ms, first answer after $($w.ElapsedMilliseconds) ms: $(([Text.Encoding]::ASCII.GetString($b,0,$n) -split "`r`n")[0])" } }catch{ $r="failed after $($w.ElapsedMilliseconds) ms: $($_.Exception.GetBaseException().GetType().Name)" }finally{ $c.Close() }
    Say "FROM WINDOWS $mode try $i | $r"; Start-Sleep 1 } }
# ends our distro and starts it again; the VM stays, so the next start finds the leftovers of another distro start
function Again { Check; EndOurs; Start-Sleep 8; Hold }
function Round($mode){ Hold; $ask=22,80,443,1,2,1023,1024,6768,6800,40000,45678,46801; $used=@(Get-NetTCPConnection -State Listen | % LocalPort); $free=@($ask | ? { $used -notcontains $_ }); Say "ports not asked because Windows has a listener there: $(@($ask | ? { $used -contains $_ }) -join ',')"
  C $mode "facts $($free -join ',')" 90; C $mode run; FromWindows $mode; if($short -or $mode -eq 'nat'){ C $mode stop; return }
  if($anyMode){ InD 'root' 'tc qdisc add dev lo clsact && tc filter add dev lo ingress protocol ip u32 match ip dport 1 0xffff action drop; echo rehearsal only, port 1 dropped: $?'; C $mode 'facts 1,2' 90 }
  Again; C $mode 'dropped 1 doubt'; FromWindows "$mode, after the dropped connect"
  Again; C $mode 'dropped 45678 doubt'
  Again; C $mode 'dropped 1 readiness'; C $mode stop
  $l=$null; $t=[Diagnostics.Stopwatch]::StartNew(); while(-not $l -and $t.Elapsed.TotalSeconds -lt 60){ Check; $x=New-Object Net.Sockets.TcpListener([Net.IPAddress]::Loopback,46810); try{ $x.Start(); $l=$x }catch{ $why=$_.Exception.GetBaseException().Message; Start-Sleep 2 } }
  if($l){ Say "Windows listener on 46810 after $($t.ElapsedMilliseconds) ms"; try{ C $mode 'other 46810 a-Windows-program-has-the-port'; if("$($script:last)" -match 'server is on 127\.0\.0\.1:(\d+)'){ FromWindows "$mode, Windows program on 46810, server says $($Matches[1])" ([int]$Matches[1]) 1 } }finally{ $l.Stop() } }else{ Say "no Windows listener on 46810 in 60 s: $why" }
  C $mode stop }
function Import { $ErrorActionPreference='Continue'; $o=& wsl.exe --import $D $dist "$root\rootfs.wsl" --version 2 2>&1 | Out-String; $x=$LASTEXITCODE; $ErrorActionPreference='Stop'; if($x -or -not (OursThere)){ throw "import failed ($x): $o" } }
$go=$false
try {
  $w=@(Reasons); if($w.Count){ throw "NOT STARTED: $($w -join '; ')" }; if($pre -gt 1500 -or $with -gt 900){ throw 'NOT STARTED: limits too long' }
  Remove-Item "$root\stop","$root\main.done","$root\watch.up" -ErrorAction SilentlyContinue; $go=$true
  Say "BEFORE $(State)"; $ids=(Distros | % { "$($_.Id) $($_.Name)" }) -join ';'; $def=DefaultId
  $r=Invoke-CimMethod -ClassName Win32_Process -MethodName Create -Arguments @{CommandLine="powershell.exe -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$root\watch.ps1`" $PID $pre $with"}; $watch=[int]$r.ProcessId; for($i=0;$i -lt 40 -and -not (Test-Path "$root\watch.up");$i++){ Start-Sleep -Milliseconds 500 }; if(-not (Test-Path "$root\watch.up")){ throw 'STOPPED: the watcher did not start' }
  $made=$true; Say 'importing'; Import; if((DefaultId) -ne $def){ throw 'STOPPED: the default distro changed' }
  InD 'root' "sysctl -qw kernel.core_pattern=/dev/null; useradd -m -s /bin/bash u; echo ours > /etc/qamove-ours; printf '[user]\ndefault=u\n[boot]\nsystemd=true\n[interop]\nappendWindowsPath=false\n' > /etc/wsl.conf; cd '/mnt/c/qamirror' && tar -xzf slot.tgz -C /home/u && cp cases.sh launch.sh rt /home/u/ && chown -R u:u /home/u && echo prepared" 300
  if($script:last -notcontains 'prepared'){ throw 'the distro could not be prepared' }; EndOurs; Start-Sleep 8
  Round 'nat'
  Check; EndOurs; Say "VM gone after $(WaitVmGone 400) s"
  Check; $s=[IO.File]::Open($cfg,[IO.FileMode]::CreateNew); $wrote=$true; $s.Write($ours,0,$ours.Length); $s.Close(); Say 'WROTE .wslconfig'
  InD 'root' 'sysctl -qw kernel.core_pattern=/dev/null; echo mode: $(wslinfo --networking-mode)'
  if($script:last -notcontains 'mode: mirrored'){ if(-not $anyMode){ throw 'mirrored networking did not come up' }; Say 'not mirrored, going on because this is a rehearsal' }
  Round 'mirrored'
} catch { $failed="$_"; Say "FAILED $failed" } finally {
  $ErrorActionPreference='Continue'
  if($go){
    if($wrote){ Say "config: $(DropCfg)" }
    if($made){ EndOurs; try{ Say "VM gone after $(WaitVmGone 200) s" }catch{ Say "$_" }; if(OursThere){ & wsl.exe --unregister $D 2>&1 | Out-Null }; Say "our distro removed: $(-not (OursThere))"; if((Test-Path $dist) -and -not (Get-ChildItem $dist -Force)){ Remove-Item $dist } }
    try{ Say "AFTER $(State)"; Say "same distros as before: $(((Distros | % { "$($_.Id) $($_.Name)" }) -join ';') -eq $ids), same default: $((DefaultId) -eq $def)" }catch{ Say "state: $_" }
    Set-Content "$root\main.done" 'done' }
  Say 'END'
}
