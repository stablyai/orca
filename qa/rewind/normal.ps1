# The drive through the share: as administrator and as a real standard Windows user, Linux user u and root, with and without "metadata". Fresh distro start each time.
$env:WSL_UTF8='1'; $log="$env:QA_OUT\log.txt"; New-Item -ItemType Directory -Force $env:QA_OUT,C:\qaacc,C:\qan | Out-Null; Set-Content C:\qaacc\seed.txt seed
$node='C:\qan\node.exe'; Copy-Item (Get-Command node).Source $node; Copy-Item qa/rewind/access.mjs,qa/rewind/run.mjs C:\qan
foreach($b in 'main','pr'){ New-Item -ItemType Directory -Force "C:\qan\$b" | Out-Null; Copy-Item "out-$b\lib.cjs" "C:\qan\$b"; $rel='src\main\worker-thread-child-process'; $w=Get-Item "src-$b\$rel\worker-thread-child-process-entry.js"; "worker of ${b}: $($w.FullName)" }
wsl --terminate qarun; wsl --export qarun C:\qan\d.tar; if($LASTEXITCODE){ throw 'export' }
Set-Content C:\qan\one.ps1 @'
param($who,$out); $env:WSL_UTF8='1'; $env:QA_OUT=$out; $env:PATH="C:\qan;C:\Windows\System32;C:\Windows;C:\Windows\System32\WindowsPowerShell\v1.0;C:\Program Files\Git\cmd;C:\Program Files\WSL"
New-Item -ItemType Directory -Force $out | Out-Null; $log="$out\log.txt"; function Say($s){ Add-Content $log $s }
Say "WHO $who $(whoami) | $((whoami /groups | Select-String 'Mandatory Label') -replace '\s+',' ')"
if($who -eq 'standard'){ New-Item -ItemType Directory -Force "$env:LOCALAPPDATA\qad" | Out-Null; $r=wsl --import qarun "$env:LOCALAPPDATA\qad" C:\qan\d.tar --version 2 2>&1; Say "import: exit $LASTEXITCODE $r" }
foreach($meta in 'plain','metadata'){ foreach($user in 'u','root'){
  $conf="[user]\ndefault=$user\n[boot]\nsystemd=false\n"; if($meta -eq 'metadata'){ $conf+="[automount]\noptions=metadata\n" }
  wsl -d qarun -u root --exec sh -c "printf '$conf' > /etc/wsl.conf; git config --global --add safe.directory '*'"; wsl --shutdown; Start-Sleep 4
  Start-Process wsl.exe '-d qarun --exec sleep 900' -WindowStyle Hidden; Start-Sleep 6
  $l="$who user, Linux user $user, mount $meta"; Say "  $l : id $(wsl -d qarun --exec id -un), $(wsl -d qarun --exec grep ' /mnt/c ' /proc/self/mountinfo)"
  C:\qan\node.exe C:\qan\access.mjs $l $log
  $a=Get-Content $log | Where-Object { $_.StartsWith("ACCESS $l |") } | Select-Object -Last 1
  if($a -and ($a.Substring($a.IndexOf('| ')+2) | ConvertFrom-Json).share.mkdir -eq 'ok'){ $env:QA_LABEL=$l; foreach($b in 'main','pr'){ C:\qan\node.exe C:\qan\run.mjs $b "C:\qan\$b\lib.cjs" mnt } } } }
Say "END $who"
'@
& powershell.exe -NoProfile -ExecutionPolicy Bypass -File C:\qan\one.ps1 administrator $env:QA_OUT
wsl --shutdown
# A throwaway account of this runner; its random password is never shown or kept.
$pw=ConvertTo-SecureString ('Aa1!'+[guid]::NewGuid().ToString('N')) -AsPlainText -Force; New-LocalUser qastd -Password $pw | Out-Null; Add-LocalGroupMember -Group Users -Member qastd -ErrorAction SilentlyContinue
$o='C:\qaacc\std'; New-Item -ItemType Directory -Force $o | Out-Null; icacls $o /grant 'qastd:(OI)(CI)F' | Out-Null; icacls C:\qan /grant 'qastd:(OI)(CI)RX' | Out-Null; icacls "$pwd" /grant 'qastd:(OI)(CI)RX' | Out-Null
$p=Start-Process powershell.exe "-NoProfile -ExecutionPolicy Bypass -File C:\qan\one.ps1 standard $o" -Credential ([pscredential]::new('qastd',$pw)) -LoadUserProfile -WorkingDirectory C:\qaacc -PassThru -RedirectStandardError "$o\err.txt" -RedirectStandardOutput "$o\out.txt"
if(!$p.WaitForExit(1500000)){ 'the standard user did not finish' }
Copy-Item "$o\*" $env:QA_OUT -Exclude log.txt; Get-Content "$o\log.txt" | Add-Content $log; Get-Content $log; Get-Content "$o\err.txt"
