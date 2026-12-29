# builds Orca's Windows add-on from src-pr and puts it where both bundles look for it: without it Orca can't ask Windows what a drive letter is
$ErrorActionPreference='Stop'; $w="$env:RUNNER_TEMP\addon"; New-Item -ItemType Directory -Force $w | Out-Null
cmd /c "git -C src-pr archive HEAD native/windows-security | C:\Windows\System32\tar.exe -x -C `"$w`""; if($LASTEXITCODE){ throw 'archive' }
Push-Location "$w\native\windows-security"
try{ '{"name":"qa-addon","version":"1.0.0","private":true}' | Set-Content package.json; npm install --ignore-scripts --no-audit --no-fund node-addon-api@8.9.2 node-gyp@13.2.0 2>&1 | Select-Object -Last 2; node node_modules/node-gyp/bin/node-gyp.js rebuild 2>&1 | Select-Object -Last 4; if($LASTEXITCODE){ throw 'node-gyp' } } finally { Pop-Location }
$f="$w\native\windows-security\build\Release\orca_windows_security.node"
foreach($b in 'main','pr'){ foreach($d in "src-$b\src\shared","out-$b"){ Copy-Item $f "$d\windows-security.node" } }
node -e "const a=require(process.argv[1]);a.driveConnectionsAsync(['C','D']).then(x=>console.log('add-on answers for C and D: '+JSON.stringify(x)))" $f; if($LASTEXITCODE){ throw 'add-on' }
