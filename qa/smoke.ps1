. "$PSScriptRoot\lib.ps1"
Log "sha=$env:QA_SHA head=$(git -C $env:QA_ROOT rev-parse HEAD) session=$((Get-Process -Id $PID).SessionId)"
Hold qarun
Log "start running=[$(Running)] $((wsl --list --verbose) -join ' / ')"
Step 'app start, 60 s idle' { Start-App smoke; Start-Sleep 60 }
Step 'screenshot' { Shot 'smoke' }
Step 'renderer' { Js "return JSON.stringify({url:location.href.slice(-40),store:!!S,text:document.body.innerText.slice(0,300)})" }
Step 'add WSL host qarun' { Js "await g().updateSettings({experimentalWslHosts:true,checkAgentCliUpdates:false,agentCliUpdateMode:'off'});const t=Date.now();const a=await window.api.runtimeEnvironments.wslHosts.add({distro:'qarun',startIfStopped:true});return JSON.stringify({ms:Date.now()-t,a}).slice(0,800)" }
Step 'screenshot 2' { Shot 'smoke2' }
Step 'main process' { MainJs "return JSON.stringify({v:process.versions.electron,ud:require('electron').app.getPath('userData')})" }
# what the runner's logon can do with a stopped distro
$lst='\\wsl.localhost\qastop\home\u'
Step 'wsl --terminate qastop' { wsl --terminate qastop }
Step 'subst S: to stopped distro' { subst S: $lst; "exit=$LASTEXITCODE"; subst }
Step 'powershell 5 start with that subst' { powershell -NoProfile -Command '1' }
Step 'subst S: /d' { subst S: /d }
Step 'share read of stopped distro' { Test-Path -LiteralPath $lst }
Step 'terminate again' { wsl --terminate qastop }
Step 'net use T: to stopped distro, session only' { net use T: \\wsl.localhost\qastop /persistent:no 2>&1 }
Step 'net use list and delete' { net use; net use T: /delete /y 2>&1 }
Step 'subst to running distro' { subst S: '\\wsl.localhost\qarun\home\u'; Test-Path S:\ ; subst S: /d }
Stop-App
Log "end running=[$(Running)]"
if(-not (Test-Path "$Out\smoke.png")){ throw 'no screenshot' }
