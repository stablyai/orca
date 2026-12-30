# shared by main.ps1, watch.ps1 and look.ps1. Ends and removes nothing but our own distro and our own .wslconfig
$env:WSL_UTF8='1'; Get-ChildItem Env: | ? { $_.Name -like 'ORCA*' } | % { Remove-Item "Env:$($_.Name)" }
$root='C:\qamirror'; $D='qamove1m'; $dist="$root\distro"; $cfg='C:\Users\runneradmin\.wslconfig'; $theirs='qastop'; $port=46800
$ours=[Text.Encoding]::ASCII.GetBytes("[wsl2]`nnetworkingMode=mirrored`n")
$lx='HKCU:\Software\Microsoft\Windows\CurrentVersion\Lxss'
function Say($s){ $l="$((Get-Date).ToUniversalTime().ToString('HH:mm:ss.fff')) $s"; if($logName){ [IO.File]::AppendAllText("$root\$logName","$l`r`n") }else{ $l } }
function Distros { @(Get-ChildItem $lx | ? { $_.PSChildName -match '^\{' } | % { $p=Get-ItemProperty $_.PSPath; [pscustomobject]@{Id=$_.PSChildName;Name=$p.DistributionName;Base=$p.BasePath} }) }
function DefaultId { (Get-ItemProperty $lx).DefaultDistribution }
# running distros by name; an answer that can't be read is an error, never "none"
function Running { $ErrorActionPreference='Continue'
  foreach($try in 1..3){ $o=((& wsl.exe -l --running 2>&1) | Out-String) -replace "`0",''; if($o -match 'no running'){ return }
    $lines=@($o -split "`r?`n" | % { ($_ -replace ' \(Default\)\s*$','').Trim() }); $n=@(Distros | % Name | ? { $lines -contains $_ }); if($n.Count){ return $n }; Start-Sleep -Milliseconds 300 }
  throw 'LIST: the list of running distros could not be read' }
function VmGone { -not (Get-Process -Name vmmemWSL,vmmem -ErrorAction SilentlyContinue) }
function SameBytes { if(-not [IO.File]::Exists($cfg)){ return $false }; [Convert]::ToBase64String([IO.File]::ReadAllBytes($cfg)) -ceq [Convert]::ToBase64String($ours) }
function DropCfg { for($i=0;$i -lt 20;$i++){ if(-not [IO.File]::Exists($cfg)){ return 'gone' }; try{ if(-not (SameBytes)){ return 'NOT OURS, left alone' }; [IO.File]::Delete($cfg) }catch{ Start-Sleep -Milliseconds 300 } }; 'COULD NOT DELETE' }
function OursThere { @(Distros | ? { $_.Name -eq $D -and ($_.Base -replace '^\\\\\?\\','').TrimEnd('\') -ieq $dist }).Count -eq 1 }
function EndOurs { $ErrorActionPreference='Continue'; if(OursThere){ & wsl.exe --terminate $D 2>&1 | Out-Null } }
function State { $d=DefaultId; "default $((Distros | ? Id -eq $d).Name), distros $((Distros | % Name) -join ','), running [$((Running) -join ',')], config $(if([IO.File]::Exists($cfg)){'there'}else{'none'}), VM gone $(VmGone)" }
function Mine($file){ @(Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" | ? { $_.ProcessId -ne $PID -and $_.CommandLine -like "*$root\$file*" }) }
# every reason not to start; empty = may start
function Reasons { $w=@(); $def=DefaultId
  if($env:USERPROFILE -ne 'C:\Users\runneradmin'){ $w+='this process has another user folder' }
  if((Distros | ? Id -eq $def).Name -ne $theirs){ $w+='the default distro is not the expected one' }
  $run=@(Running); if($run.Count){ $w+="running: $($run -join ',')" }
  if(-not (VmGone)){ $w+='the WSL VM runs' }; if([IO.File]::Exists($cfg)){ $w+='there is a .wslconfig' }
  $free=[math]::Round((Get-CimInstance Win32_OperatingSystem).FreePhysicalMemory/1MB,1); if($free -lt 4){ $w+="only $free GB memory free" }
  $disk=[math]::Round((Get-PSDrive $root.Substring(0,1)).Free/1GB,1); if($disk -lt 15){ $w+="only $disk GB disk free" }
  if(@(Distros | ? Name -eq $D).Count){ $w+='a distro with our name is there' }; if(Test-Path $dist){ $w+='our distro folder is there' }
  if(@(Get-NetTCPConnection -LocalPort $port -ErrorAction SilentlyContinue).Count){ $w+="port $port is in use" }
  if(@(Mine 'main.ps1').Count + @(Mine 'watch.ps1').Count){ $w+='main.ps1 or watch.ps1 runs' }
  $n=0; foreach($l in Get-Content "$root\sums.txt"){ $h,$f=$l -split '\s+',2; $n++; if(-not (Test-Path "$root\$f") -or (Get-FileHash "$root\$f").Hash -ne $h){ $w+="$f is missing or differs" } }; if($n -ne 10){ $w+="sums.txt has $n lines" }
  $w }
