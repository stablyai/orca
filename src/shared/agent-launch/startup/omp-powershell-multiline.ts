import { escapePowerShellNativeArgQuotesExpression } from '../../shell/launch/powershell-native-argument'

// Resolve in the terminal after profiles load. npm's .cmd stops at LF, and the .ps1
// forwards quotes through PowerShell 5.1's legacy native argument handling.
export function powerShellOmpMultilineCommand(program: string): string {
  const escapeQuotes = escapePowerShellNativeArgQuotesExpression('$_')
  const invoke = String.raw`& { param($name)
    $cmd = Get-Command $name -ErrorAction Stop | Select-Object -First 1;
    $wrapped = $cmd.CommandType -eq 'Function' -and $cmd.Definition.Contains('__OrcaOmpShouldSkipExtension');
    if ($wrapped) {
      $cmd = Get-Command $name -CommandType Application,ExternalScript -ErrorAction Stop | Select-Object -First 1
    };
    if ($cmd.CommandType -notin 'Application','ExternalScript' -or $cmd.Source -notmatch '\.(cmd|bat|ps1)$') {
      & $name @args; return
    };
    $dir = Split-Path -LiteralPath $cmd.Source;
    $shim = Get-Content -LiteralPath $cmd.Source -Raw -ErrorAction Stop;
    if ($cmd.Source -like '*.ps1') {
      if ($shim -notmatch '(?m)^\s*& "bun\$exe"\s+"\$basedir/(node_modules|\.\.)/@oh-my-pi/pi-coding-agent/dist/cli\.js" \$args\s*$') {
        & $name @args; return
      }
    } elseif ($shim -notmatch 'SET "_prog=bun"' -or $shim -notmatch '"%_prog%"\s+"%dp0%\\(node_modules|\.\.)\\@oh-my-pi\\pi-coding-agent\\dist\\cli\.js"\s+%\*\s*$') {
      $global:LASTEXITCODE = 1; throw 'Orca: Cannot pass multiline text through this OMP batch file. Use omp.exe or the npm OMP launcher.'
    };
    $js = "$dir\$($Matches[1])\@oh-my-pi\pi-coding-agent\dist\cli.js";
    if (!(Test-Path -LiteralPath $js -PathType Leaf)) {
      $global:LASTEXITCODE = 1; throw 'Orca: OMP npm entry point not found.'
    };
    $bun = "$dir\bun.exe";
    if (!(Test-Path -LiteralPath $bun -PathType Leaf)) {
      $bun = (Get-Command bun.exe -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
    };
    $argv = $args;
    if ($wrapped -and $env:ORCA_OMP_STATUS_EXTENSION -and (Test-Path -LiteralPath $env:ORCA_OMP_STATUS_EXTENSION -PathType Leaf)) {
      $flags = @('--extension', $env:ORCA_OMP_STATUS_EXTENSION);
      if ($argv[0] -eq 'launch') {
        $argv = @('launch') + $flags + $argv[1..($argv.Count - 1)]
      } else { $argv = $flags + $argv }
    };
    $line = (@($js) + $argv | ForEach-Object { '"' + ((${escapeQuotes}) -replace '(\\+)\z', '$1$1') + '"' }) -join ' ';
    $start = [Diagnostics.ProcessStartInfo]::new($bun, $line);
    $start.UseShellExecute = $false;
    $start.WorkingDirectory = $PWD.ProviderPath;
    $child = [Diagnostics.Process]::Start($start);
    try { $child.WaitForExit(); $global:LASTEXITCODE = $child.ExitCode } finally { $child.Dispose() }
  }`
  return `${invoke.replace(/\r?\n\s*/g, ' ')} ${program}`
}
