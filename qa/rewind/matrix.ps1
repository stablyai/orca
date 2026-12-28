# who starts the distro x who opens the folder x default user x drive mount options; the distro is started fresh for each
$node=(Get-Command node).Source; $env:WSL_UTF8='1'; $log="$env:QA_OUT\log.txt"; New-Item -ItemType Directory -Force $env:QA_OUT,C:\qaacc | Out-Null; Set-Content C:\qaacc\seed.txt seed
function Say($s){ $s; Add-Content $log $s }
$prin=New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Limited; $n=0
# Runs lines as a normal, not elevated program of the same Windows user. -Stay: doesn't wait for the end.
function Limited($lines,[switch]$Stay){ $script:n++; $f="$pwd\lim$n.cmd"; $d="$pwd\lim$n.done"; Set-Content $f (@('@echo off',"cd /d $pwd","set QA_OUT=$env:QA_OUT","set QA_LABEL=$env:QA_LABEL","set PATH=$env:PATH")+$lines+"echo done > `"$d`"") -Encoding ascii
  Register-ScheduledTask -TaskName "qa$n" -Action (New-ScheduledTaskAction -Execute cmd.exe -Argument "/c `"$f`"") -Principal $prin -Force | Out-Null; Start-ScheduledTask "qa$n"; if($Stay){ Start-Sleep 6; return }
  for($i=0;$i -lt 150 -and !(Test-Path $d);$i++){ Start-Sleep 2 }; if(!(Test-Path $d)){ Say "LIMITED PROGRAM $n DID NOT END, result $((Get-ScheduledTaskInfo "qa$n").LastTaskResult)" } }
function Fresh($starter){ wsl --shutdown; Start-Sleep 4; if($starter -eq 'elevated'){ Start-Process wsl.exe '-d qarun --exec sleep 900' -WindowStyle Hidden; Start-Sleep 6 } else { Limited 'wsl.exe -d qarun --exec sleep 900' -Stay } ; Say "  running: $((wsl -l --running -q) -join ',')" }
foreach($meta in 'plain','metadata'){ foreach($user in 'u','root'){
  $conf="[user]\ndefault=$user\n[boot]\nsystemd=false\n"+$(if($meta -eq 'metadata'){ '[automount]\noptions=\"metadata\"\n' }); wsl -d qarun -u root --exec sh -c "printf '$conf' > /etc/wsl.conf; git config --global --add safe.directory '*'"
  foreach($starter in 'elevated','limited'){
    Fresh $starter; Say "  user $((wsl -d qarun --exec id -un)), $(wsl -d qarun --exec grep ' /mnt/c ' /proc/self/mountinfo)"
    foreach($order in 'elevated','limited'){ $l="mount $meta, user $user, started by $starter, opened by $order"; if($order -eq 'elevated'){ & $node qa/rewind/access.mjs $l $log } else { Limited "`"$node`" qa\rewind\access.mjs `"$l`" `"$log`"" } }
    # Case 5 where the share lets this program write.
    foreach($order in 'elevated','limited'){ $l="mount $meta, user $user, started by $starter, opened by $order"; $a=Get-Content $log | Where-Object { $_.StartsWith("ACCESS $l |") } | Select-Object -Last 1; if($a -and ($a.Substring($a.IndexOf('| ')+2) | ConvertFrom-Json).share.mkdir -eq 'ok'){ $env:QA_LABEL="$meta $user $starter $order"
      foreach($b in 'main','pr'){ if($order -eq 'elevated'){ & $node qa/rewind/run.mjs $b "$pwd\out-$b\lib.cjs" mnt } else { Limited "`"$node`" qa\rewind\run.mjs $b `"$pwd\out-$b\lib.cjs`" mnt" } } } } } } }
Get-Content $log | Where-Object { $_ -match '^ACCESS|VERDICT|DID NOT' }
