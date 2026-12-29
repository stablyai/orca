# A WSL 2 guest: Orca's pinned Node does not start in WSL 1 ("Exec format error").
$ErrorActionPreference = 'Stop'
wsl.exe --update --web-download; wsl.exe --version
$rootfs = Join-Path $env:RUNNER_TEMP 'noble-rootfs.tar.gz'
Invoke-WebRequest 'https://releases.ubuntu.com/24.04.4/ubuntu-24.04.4-wsl-amd64.wsl' -OutFile $rootfs
if ((Get-FileHash $rootfs -Algorithm SHA256).Hash.ToLowerInvariant() -ne '9b2f7730dc68227dd04a9f3e5eab86ad85caf556b8606ad94f1f29ff5c4fd3f5') { throw 'Ubuntu rootfs checksum mismatch' }
wsl.exe --import Ubuntu (Join-Path $env:RUNNER_TEMP 'orca-wsl-ubuntu') $rootfs --version 2
if ($LASTEXITCODE -ne 0) { throw "WSL 2 import failed: $LASTEXITCODE" }
wsl.exe --list --verbose
wsl.exe -d Ubuntu -u root --exec /bin/uname -a
if ($LASTEXITCODE -ne 0) { throw 'the WSL 2 guest did not start' }
