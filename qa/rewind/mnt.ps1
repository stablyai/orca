# Is \\wsl.localhost\<distro>\mnt\c closed for everybody, or only for an administrator, or only for this Linux user?
$node=(Get-Command node).Source; $env:WSL_UTF8='1'
function Both { foreach($b in 'main','pr'){ & $node qa/rewind/run.mjs $b "$pwd\out-$b\lib.cjs" mnt } }
$env:QA_LABEL='as is'; Both
wsl -d qarun -u root --exec sh -c 'ps -eo pid,ppid,user,args; for p in /proc/[0-9]*; do echo "$p $(readlink $p/ns/mnt) $(tr "\0" " " < $p/cmdline 2>/dev/null)"; done; ls -ld /mnt /mnt/c'
wsl -d qarun -u root --exec git config --global --add safe.directory '*'
wsl --manage qarun --set-default-user root; wsl --terminate qarun; $env:QA_LABEL='default user root'; Both
wsl --manage qarun --set-default-user u; wsl --shutdown; Start-Sleep 5
# As a normal, not elevated program of the same Windows user, which also starts the distro.
$cmd="$pwd\limited.cmd"; $done="$pwd\limited.done"; $lines=@('@echo off',"cd /d $pwd","set QA_OUT=$env:QA_OUT",'set QA_LABEL=not elevated',"set PATH=$env:PATH")
foreach($b in 'main','pr'){ $lines+="`"$node`" qa\rewind\run.mjs $b `"$pwd\out-$b\lib.cjs`" mnt >> `"$env:QA_OUT\limited.log`" 2>&1" }; $lines+="whoami /groups | findstr Mandatory >> `"$env:QA_OUT\limited.log`"","echo done > `"$done`""
Set-Content $cmd $lines -Encoding ascii
$a=New-ScheduledTaskAction -Execute 'cmd.exe' -Argument "/c `"$cmd`""; $p=New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Limited
Register-ScheduledTask -TaskName qa-limited -Action $a -Principal $p -Force | Out-Null; Start-ScheduledTask qa-limited
for($i=0;$i -lt 90 -and !(Test-Path $done);$i++){ Start-Sleep 5 }; "limited task: done $(Test-Path $done), result $((Get-ScheduledTaskInfo qa-limited).LastTaskResult)"; Get-Content "$env:QA_OUT\limited.log" -ErrorAction SilentlyContinue
