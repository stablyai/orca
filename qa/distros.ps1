$ErrorActionPreference='Stop'; $env:WSL_UTF8='1'
"session=$((Get-Process -Id $PID).SessionId) user=$(whoami)"; query session; "EnableLinkedConnections/LUA=$((Get-ItemProperty HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System).EnableLUA)"
wsl --version; wsl --status; wsl --list --verbose
$t="$env:RUNNER_TEMP\wsl"; New-Item -ItemType Directory -Force $t | Out-Null
function Get-Pinned($url,$sha,$out){ curl.exe -fsSL --retry 3 -o $out $url; if($LASTEXITCODE){throw $url}; if((Get-FileHash $out -Algorithm SHA256).Hash -ne $sha){throw "bad hash $url"} }
Get-Pinned 'https://releases.ubuntu.com/24.04.4/ubuntu-24.04.4-wsl-amd64.wsl' '9b2f7730dc68227dd04a9f3e5eab86ad85caf556b8606ad94f1f29ff5c4fd3f5' "$t\u.wsl"
Get-Pinned 'https://nodejs.org/dist/v22.23.4/node-v22.23.4-linux-x64.tar.xz' '1805bcd35e6815559bd2eb97db438d3fdb0eb3a5e6a977b7c1badca76337e9ce' "$t\node.tar.xz"
$gt='/mnt/'+$t.Substring(0,1).ToLower()+$t.Substring(2).Replace('\','/'); $here='/mnt/'+$PSScriptRoot.Substring(0,1).ToLower()+$PSScriptRoot.Substring(2).Replace('\','/')
foreach($n in 'qarun','qastop'){
  wsl --import $n "$t\$n" "$t\u.wsl" --version 2; if($LASTEXITCODE){throw "import $n"}
  wsl -d $n -u root -- bash "$here/guest-setup.sh" "$gt/node.tar.xz"; if($LASTEXITCODE){throw "setup $n"}
  wsl --terminate $n | Out-Null
}
wsl --list --verbose
