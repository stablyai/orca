import { quotePosixShell } from '../../../../../shared/shell/launch/shell-argument-quoting'
import { quotePowerShellLiteral } from '../../../../../shared/shell/launch/powershell-native-argument'
import { powerShellCommand } from '../../../../ssh/remote-exec/ssh-remote-powershell'

export function posixVerificationCommand(
  cwd: string,
  command: string,
  timeoutMs: number,
  tailBytes: number
): string {
  // Bash monitor mode gives the verifier and its watchdog separate process groups without setsid.
  const supervise = [
    'cd -- "$1" || exit',
    'set -m',
    'bash -c "$2" </dev/null &',
    'worker=$!',
    '(trap "" HUP; sleep "$3"; kill -KILL -- "-$worker" 2>/dev/null) </dev/null >/dev/null 2>&1 &',
    'watchdog=$!',
    'wait "$worker"',
    'status=$?',
    'kill -KILL -- "-$watchdog" 2>/dev/null || :',
    'wait "$watchdog" 2>/dev/null || :',
    'kill -KILL -- "-$worker" 2>/dev/null || :',
    'exit "$status"'
  ].join('\n')
  const capture = 'set -o pipefail; bash -c "$1" orca-verify "$2" "$3" "$4" 2>&1 | tail -c "$5"'
  return [
    'bash -c',
    ...[
      capture,
      'orca-verify-capture',
      supervise,
      cwd,
      command,
      String(timeoutMs / 1_000),
      String(tailBytes)
    ].map(quotePosixShell)
  ].join(' ')
}

export function windowsVerificationCommand(
  cwd: string,
  command: string,
  timeoutMs: number
): string {
  const childScript = [
    "$ErrorActionPreference = 'Stop'",
    '[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding',
    '$OutputEncoding = [Console]::OutputEncoding',
    '$LASTEXITCODE = $null',
    '& ([ScriptBlock]::Create($env:ORCA_SSH_VERIFY_SCRIPT))',
    '$succeeded = $?',
    'if ($LASTEXITCODE) { exit $LASTEXITCODE }',
    'if (!$succeeded) { exit 1 }',
    'exit 0'
  ].join('; ')
  return powerShellCommand(
    [
      "$ErrorActionPreference = 'Stop'",
      '$start = New-Object System.Diagnostics.ProcessStartInfo',
      "$start.FileName = Join-Path $PSHOME 'powershell.exe'",
      `$start.Arguments = ${quotePowerShellLiteral(`-NoProfile -NonInteractive -Command "${childScript}"`)}`,
      `$start.WorkingDirectory = ${quotePowerShellLiteral(cwd)}`,
      `$start.EnvironmentVariables['ORCA_SSH_VERIFY_SCRIPT'] = ${quotePowerShellLiteral(command)}`,
      '$start.UseShellExecute = $false',
      '$start.CreateNoWindow = $true',
      '$start.RedirectStandardInput = $true',
      '$start.RedirectStandardOutput = $true',
      '$start.RedirectStandardError = $true',
      '$worker = [System.Diagnostics.Process]::Start($start)',
      '$worker.StandardInput.Close()',
      '$out = $worker.StandardOutput.BaseStream.CopyToAsync([Console]::OpenStandardOutput())',
      '$err = $worker.StandardError.BaseStream.CopyToAsync([Console]::OpenStandardError())',
      `if (!$worker.WaitForExit(${timeoutMs})) {`,
      "  $kill = Join-Path $env:SystemRoot 'System32\\taskkill.exe'",
      '  & $kill /PID $worker.Id /T /F | Out-Null',
      "  if ($LASTEXITCODE -ne 0 -or !$worker.WaitForExit(5000)) { throw 'Verification process tree could not be stopped.' }",
      "  [Console]::Error.WriteLine('Verification timed out.')",
      '  exit 124',
      '}',
      "if (![System.Threading.Tasks.Task]::WaitAll([System.Threading.Tasks.Task[]] @($out, $err), 5000)) { throw 'Verification output did not close.' }",
      'exit $worker.ExitCode'
    ].join('\n')
  )
}
