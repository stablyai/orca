# undo.ps1: needs no other file, may run at any time and again. Removes our .wslconfig (only if byte for byte ours), ends and unregisters only our distro (name and folder must match). Starts no distro, no --shutdown
$env:WSL_UTF8='1'; $root='C:\qamirror'; $D='qamove1m'; $dist="$root\distro"; $cfg='C:\Users\runneradmin\.wslconfig'; $lx='HKCU:\Software\Microsoft\Windows\CurrentVersion\Lxss'
$ours=[Convert]::ToBase64String([Text.Encoding]::ASCII.GetBytes("[wsl2]`nnetworkingMode=mirrored`n"))
function Drop { $did='not there'; for($i=0;$i -lt 20;$i++){ if(-not [IO.File]::Exists($cfg)){ return $did }; try{ if([Convert]::ToBase64String([IO.File]::ReadAllBytes($cfg)) -cne $ours){ return 'NOT OURS, left alone' }; [IO.File]::Delete($cfg); $did='removed' }catch{ Start-Sleep -Milliseconds 300 } }; 'COULD NOT DELETE' }
function Named { @(Get-ChildItem $lx | ? { $_.PSChildName -match '^\{' } | % { Get-ItemProperty $_.PSPath } | ? { $_.DistributionName -eq $D }) }
function Procs { @(Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" | ? { $_.ProcessId -ne $PID -and ($_.CommandLine -like "*$root\main.ps1*" -or $_.CommandLine -like "*$root\watch.ps1*") }).Count }
if(Test-Path $root){ Set-Content "$root\stop" 'UNDO' }
"config, first pass: $(Drop)"
$n=@(Named); if(-not $n.Count){ 'our distro: not there' }elseif($n.Count -ne 1 -or ($n[0].BasePath -replace '^\\\\\?\\','').TrimEnd('\') -ine $dist){ 'our distro: A DISTRO WITH THIS NAME HAS ANOTHER FOLDER, left alone' }else{
  & wsl.exe --terminate $D 2>&1 | Out-Null; for($i=0;$i -lt 60 -and (Procs);$i++){ Start-Sleep 1 }
  if(@(Named).Count){ & wsl.exe --unregister $D 2>&1 | Out-Null }; "our distro: $(if(@(Named).Count){'STILL THERE'}else{'removed'})" }
for($i=0;$i -lt 60 -and (Procs);$i++){ Start-Sleep 1 }
"config, last pass: $(Drop)"; if((Test-Path $dist) -and -not (Get-ChildItem $dist -Force)){ Remove-Item $dist }
"our scripts still running: $(Procs)"; "WSL VM still there: $([bool](Get-Process -Name vmmemWSL,vmmem -ErrorAction SilentlyContinue)) (a distro started while it is there still gets the old network mode)"
((& wsl.exe -l --verbose 2>&1) | Out-String) -replace "`0",''
