$env:WSL_UTF8='1'; $global:Out=$env:QA_OUT; New-Item -ItemType Directory -Force $Out | Out-Null
function Log($m){ $l="$([DateTime]::UtcNow.ToString('HH:mm:ss.fff')) $m"; Write-Host $l; Add-Content "$Out\log.txt" $l }
function Running { (@(wsl --list --running --quiet) | % { "$_".Trim() } | ? { $_ -match '^qa\w+$' }) -join ',' }
function Step($name,[scriptblock]$b){ $r0=Running; $t=Get-Date; try{ $v=& $b }catch{ $v="THREW $_" }; $ms=[int]((Get-Date)-$t).TotalMilliseconds; Start-Sleep 2
  Log "STEP $name | running before=[$r0] after=[$(Running)] | ${ms}ms | $(($v | Out-String).Trim())" }
function Hold($n){ $script:Held=Start-Process wsl.exe -ArgumentList '-d',$n,'--','sleep','infinity' -PassThru -WindowStyle Hidden; Start-Sleep 5 }
$global:Cdp=9881; $global:Insp=9899
function Start-App([string]$tag){
  $h="$env:RUNNER_TEMP\home-$tag"; $global:Ud="$env:RUNNER_TEMP\ud-$tag"
  foreach($d in $h,"$h\AppData\Roaming","$h\AppData\Local","$h\.claude","$h\.codex",$Ud){ New-Item -ItemType Directory -Force $d | Out-Null }
  Set-Content "$h\.gitconfig" "[user]`n`tname = qa`n`temail = qa@example.invalid`n"
  $save=@{}; Get-ChildItem env: | % { $save[$_.Name]=$_.Value }
  Get-ChildItem env: | ? { $_.Name -like 'ORCA_*' -or $_.Name -like 'GITHUB_*' -or $_.Name -like 'ACTIONS_*' -or $_.Name -like 'RUNNER_*' -or $_.Name -in 'CI','NODE_OPTIONS','WSL_UTF8','WSLENV','GH_TOKEN' } | % { Remove-Item "env:$($_.Name)" }
  $env:USERPROFILE=$h; $env:HOME=$h; $env:APPDATA="$h\AppData\Roaming"; $env:LOCALAPPDATA="$h\AppData\Local"; $env:CLAUDE_CONFIG_DIR="$h\.claude"; $env:CODEX_HOME="$h\.codex"
  $env:ORCA_BACKGROUND_LAUNCH='1'
  try { $global:App=Start-Process "$env:QA_ROOT\node_modules\electron\dist\electron.exe" -WorkingDirectory $env:QA_ROOT -ArgumentList $env:QA_ROOT,"--remote-debugging-port=$Cdp","--inspect=$Insp","--user-data-dir=$Ud" -RedirectStandardOutput "$Out\app-$tag.log" -RedirectStandardError "$Out\app-$tag.err.log" -PassThru }
  finally { Get-ChildItem env: | ? { -not $save.ContainsKey($_.Name) } | % { Remove-Item "env:$($_.Name)" }; foreach($k in $save.Keys){ Set-Item "env:$k" $save[$k] } }
  $e=(Get-Date).AddSeconds(180); while((Get-Date) -lt $e -and -not $App.HasExited){ try{ if((Invoke-RestMethod "http://127.0.0.1:$Cdp/json/list" -TimeoutSec 2) | ? { $_.type -eq 'page' -and $_.url -match 'index.html' }){ return "page up, pid=$($App.Id)" } }catch{}; Start-Sleep 1 }
  "NO PAGE exited=$($App.HasExited) code=$($App.ExitCode)"
}
function Stop-App { if($App -and -not $App.HasExited){ taskkill /PID $App.Id /T /F | Out-Null } }
function Js([string]$expr){ $expr | node "$PSScriptRoot\cdp.mjs" eval $Cdp }
function MainJs([string]$expr){ $expr | node "$PSScriptRoot\cdp.mjs" main $Insp }
function Shot([string]$n){ node "$PSScriptRoot\cdp.mjs" shot $Cdp "$Out\$n.png" }
$env:QA_ROOT=$env:GITHUB_WORKSPACE
