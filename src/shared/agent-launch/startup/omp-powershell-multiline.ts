import { escapePowerShellNativeArgQuotesExpression } from '../../shell/launch/powershell-native-argument'
import { withFreshOmpLaunch } from './omp-fresh-launch'
import type { AgentStartupShell } from './tui-agent-startup-shell'

// Resolve in the terminal after profiles load. npm's .cmd stops at LF, and the .ps1
// forwards quotes through PowerShell 5.1's legacy native argument handling. Any launcher
// this cannot read, or a locked-down PowerShell without .NET access, still starts OMP itself.
function powerShellOmpMultilineCommand(program: string): string {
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
    $shim = Get-Content -LiteralPath $cmd.Source -Raw -ErrorAction SilentlyContinue;
    $ps1 = $cmd.Source -like '*.ps1';
    $entry = if ($ps1) { '(?m)^\s*& "bun\$exe"\s+"\$basedir/(node_modules|\.\.)/@oh-my-pi/pi-coding-agent/(dist/cli\.js|src/cli\.ts)" \$args\s*$' }
      else { '"%_prog%"\s+"%dp0%\\(node_modules|\.\.)\\@oh-my-pi\\pi-coding-agent\\(dist\\cli\.js|src\\cli\.ts)"\s+%\*\s*$' };
    $js = if (($ps1 -or $shim -match 'SET "_prog=bun"') -and $shim -match $entry) { "$dir\$($Matches[1])\@oh-my-pi\pi-coding-agent\$($Matches[2])" };
    $bun = "$dir\bun.exe";
    if (!(Test-Path -LiteralPath $bun -PathType Leaf)) {
      $bun = Get-Command bun.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1 -ExpandProperty Source
    };
    if (!$js -or !$bun -or !(Test-Path -LiteralPath $js -PathType Leaf) -or $ExecutionContext.SessionState.LanguageMode -ne 'FullLanguage') {
      if (!$ps1) { Write-Warning 'Orca: This OMP batch file may drop prompt text after the first line. Use omp.exe or the npm OMP launcher.' -WarningAction Continue };
      & $name @args; return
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

export function withOmpPromptLaunch(
  command: string,
  shell: AgentStartupShell,
  promptArg: string,
  launch: { prompt: string; platform: NodeJS.Platform; isRemote?: boolean }
): string {
  const multilineOnLocalWindows =
    launch.platform === 'win32' && !launch.isRemote && /[\r\n]/.test(launch.prompt.trim())
  return withFreshOmpLaunch(
    command,
    shell,
    promptArg,
    multilineOnLocalWindows ? powerShellOmpMultilineCommand : undefined
  )
}
