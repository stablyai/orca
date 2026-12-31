# who starts the distro x who opens C: through \\wsl.localhost x default user x mount options. Every command has a time limit, so a hanging access can't hold the runner
$node=(Get-Command node).Source; $env:WSL_UTF8='1'; $log="$env:QA_OUT\log.txt"; New-Item -ItemType Directory -Force $env:QA_OUT,C:\qaacc | Out-Null; Set-Content C:\qaacc\seed.txt seed; $end=(Get-Date).AddMinutes(40)
function Say($s){ $s="$((Get-Date).ToUniversalTime().ToString('HH:mm:ss')) $s"; $s; Add-Content $log $s }
# Runs a program for at most $sec seconds and gives back its output; a hanging one is ended.
function Lim($sec,$file,[string[]]$a){ $o="$env:RUNNER_TEMP\lim-out.txt"; Remove-Item $o,"$o.err" -ErrorAction SilentlyContinue; $p=Start-Process $file -ArgumentList $a -NoNewWindow -PassThru -RedirectStandardOutput $o -RedirectStandardError "$o.err"; $null=$p.Handle; if(!$p.WaitForExit($sec*1000)){ taskkill /T /F /PID $p.Id | Out-Null; Say "  HUNG after $sec s: $file $($a -join ' ')"; return $null }; return (Get-Content $o -Raw -ErrorAction SilentlyContinue) }
$prin=New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Limited; $n=0
# The same as a normal, not elevated program of this Windows user.
function Limited($line,$sec){ $script:n++; $f="$pwd\lim$n.cmd"; $d="$pwd\lim$n.done"; Set-Content $f @('@echo off',"cd /d $pwd","set QA_OUT=$env:QA_OUT","set PATH=$env:PATH",$line,"echo done > `"$d`"") -Encoding ascii
  Register-ScheduledTask -TaskName "qa$n" -Action (New-ScheduledTaskAction -Execute cmd.exe -Argument "/c `"$f`"") -Principal $prin -Force | Out-Null; Start-ScheduledTask "qa$n"; if(!$sec){ Start-Sleep 6; return }
  for($i=0;$i -lt $sec -and !(Test-Path $d);$i++){ Start-Sleep 1 }; if(!(Test-Path $d)){ Say "  HUNG after $sec s, not elevated: $line"; Stop-ScheduledTask "qa$n" } }
foreach($meta in 'plain','metadata'){ foreach($user in 'u','root'){ foreach($starter in 'elevated','limited'){
  if((Get-Date) -gt $end){ Say "NOT RUN, out of time: mount $meta, user $user, started by $starter"; continue }
  $conf="[user]\ndefault=$user\n[boot]\nsystemd=false\n"+$(if($meta -eq 'metadata'){ "[automount]\noptions=metadata\n" }); Set-Content "$env:RUNNER_TEMP\conf.sh" "printf '$conf' > /etc/wsl.conf" -NoNewline; $t='/mnt/'+$env:RUNNER_TEMP.Substring(0,1).ToLower()+$env:RUNNER_TEMP.Substring(2).Replace('\','/')
  $null=Lim 60 wsl.exe @('-d','qarun','-u','root','--exec','sh',"$t/conf.sh"); $null=Lim 60 wsl.exe @('--shutdown'); Start-Sleep 4
  if($starter -eq 'elevated'){ Start-Process wsl.exe '-d qarun --exec sleep 900' -WindowStyle Hidden; Start-Sleep 6 } else { Limited 'wsl.exe -d qarun --exec sleep 900' 0 }
  Say "mount $meta, user $((Lim 40 wsl.exe @('-d','qarun','--exec','id','-un'))), started by $starter; $((Lim 40 wsl.exe @('-d','qarun','--exec','grep',' /mnt/c ','/proc/self/mountinfo')))".Trim()
  foreach($who in 'elevated','limited'){ $l="mount-$meta,user-$user,started-by-$starter,opened-by-$who"; if($who -eq 'elevated'){ $null=Lim 45 $node @('qa/rewind/access.mjs',$l,$log) } else { Limited "`"$node`" qa\rewind\access.mjs `"$l`" `"$log`"" 45 }
    if(!(Select-String -Path $log -SimpleMatch "ACCESS $l |" -Quiet)){ Say "VERDICT NO RESULT $l" } } } } }
Say 'done'
