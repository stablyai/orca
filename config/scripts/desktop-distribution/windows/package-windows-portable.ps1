[CmdletBinding()]
param(
  [string]$UnpackedDir = 'dist\win-unpacked',
  [string]$OutDir = 'dist',
  [string]$Version = (Get-Content -Raw -LiteralPath 'package.json' | ConvertFrom-Json).version,
  [string]$SevenZip = '7z.exe',
  # Local builds are unsigned, so previews skip the signature check. Never publish one.
  [switch]$Preview
)
$ErrorActionPreference = 'Stop'
if ($Version -notmatch '^\d+\.\d+\.\d+(-rc\.\d+(\.(0|[1-9]\d*|[0-9A-Za-z]*[A-Za-z][0-9A-Za-z]*))?)?$') { throw "Invalid release version: $Version" }
$source = (Resolve-Path -LiteralPath $UnpackedDir).Path
$out = [IO.Directory]::CreateDirectory([IO.Path]::GetFullPath($OutDir, $PWD.Path)).FullName
$stage = Join-Path $out ('.portable-' + [guid]::NewGuid().ToString('N'))
$root = Join-Path $stage 'Orca'
$launcher = Join-Path $root 'Orca.exe'
$name = if ($Preview) { 'orca-windows-x64-portable-preview.zip' } else { 'orca-windows-x64-portable.zip' }
try {
  foreach ($agent in 'Codex','Claude','DeepSeek') {
    [void][IO.Directory]::CreateDirectory("$root\backends\$agent")
  }
  [IO.File]::WriteAllText("$root\backends\paths.txt", @"
# One trusted local CLI directory per line. Relative paths start at the Orca folder.
# No quotes, arguments or environment variables. Restart Orca to rescan.
# ..\Tools\Claude\bin
# D:\Tools\Codex
"@)
  [void][IO.Directory]::CreateDirectory("$root\data")
  [IO.File]::WriteAllText("$root\data\.keep", '')
  Copy-Item -Recurse -LiteralPath $source -Destination "$root\app"
  # Only the installer uses these.
  foreach ($unused in 'elevate.exe', 'app-update.yml') { [IO.File]::Delete("$root\app\resources\$unused") }
  [IO.File]::WriteAllText("$root\app\resources\package-type", 'portable')
  [IO.File]::WriteAllText("$root\app\portable-version.txt", $Version)
  Copy-Item -LiteralPath "$root\app\resources\bin\orca-portable.exe" -Destination $launcher
  Copy-Item -LiteralPath "$PSScriptRoot\portable-readme.txt" -Destination "$root\README.txt"
  Copy-Item -LiteralPath "$PSScriptRoot\..\..\..\..\LICENSE" -Destination "$root\LICENSE.txt"
  if (!$Preview) {
    # The launcher applies the same check to every update.
    $inspection = Start-Process -FilePath $launcher -ArgumentList '--inspect' -WindowStyle Hidden -Wait -PassThru
    if ($inspection.ExitCode) { throw (Get-Content -Raw -LiteralPath "$root\.portable\last-error.txt") }
    Remove-Item -Recurse -Force -LiteralPath "$root\.portable"
  }
  Push-Location -LiteralPath $stage
  try {
    & $SevenZip a -tzip -mx=5 -bsp0 -bso0 $name 'Orca'
    if ($LASTEXITCODE) { throw 'Portable archive failed' }
  } finally { Pop-Location }
  $sha = (Get-FileHash -LiteralPath "$stage\$name" -Algorithm SHA256).Hash.ToLowerInvariant()
  [IO.File]::WriteAllText("$stage\$name.sha256", "$sha  $name`n")
  Move-Item -Force -LiteralPath "$stage\$name", "$stage\$name.sha256" -Destination $out
  Write-Output "$out\$name $sha"
} finally {
  if (Test-Path -LiteralPath $stage) { Remove-Item -Recurse -Force -LiteralPath $stage }
}
