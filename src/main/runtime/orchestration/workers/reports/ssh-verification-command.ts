import { quotePosixShell } from '../../../../../shared/shell/launch/shell-argument-quoting'
import { quotePowerShellLiteral } from '../../../../../shared/shell/launch/powershell-native-argument'
import { powerShellCommand } from '../../../../ssh/remote-exec/ssh-remote-powershell'
import { WINDOWS_SSH_VERIFICATION_JOB } from './windows-ssh-verification-job'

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
  timeoutMs: number,
  cleanupMarker: string
): string {
  const childScript = [
    "$ErrorActionPreference = 'Stop'",
    '[Console]::OutputEncoding = New-Object System.Text.UTF8Encoding',
    '$OutputEncoding = [Console]::OutputEncoding',
    "if ([Console]::ReadLine() -cne 'run') { exit 1 }",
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
      '$job = $worker = $null',
      '$admitted = $false',
      '$clean = $false',
      'try {',
      `  Add-Type -TypeDefinition ${quotePowerShellLiteral(WINDOWS_SSH_VERIFICATION_JOB)}`,
      '  $job = [OrcaVerificationJob]::Create()',
      '  $start = New-Object System.Diagnostics.ProcessStartInfo',
      "  $start.FileName = Join-Path $PSHOME 'powershell.exe'",
      `  $start.Arguments = ${quotePowerShellLiteral(`-NoProfile -NonInteractive -Command "${childScript}"`)}`,
      `  $start.WorkingDirectory = ${quotePowerShellLiteral(cwd)}`,
      `  $start.EnvironmentVariables['ORCA_SSH_VERIFY_SCRIPT'] = ${quotePowerShellLiteral(command)}`,
      '  $start.UseShellExecute = $false',
      '  $start.CreateNoWindow = $true',
      '  $start.RedirectStandardInput = $true',
      '  $start.RedirectStandardOutput = $true',
      '  $start.RedirectStandardError = $true',
      '  $worker = [System.Diagnostics.Process]::Start($start)',
      '  $out = $worker.StandardOutput.BaseStream.CopyToAsync([Console]::OpenStandardOutput())',
      '  $err = $worker.StandardError.BaseStream.CopyToAsync([Console]::OpenStandardError())',
      '  [OrcaVerificationJob]::Assign($job, $worker)',
      '  $admitted = $true',
      "  $worker.StandardInput.WriteLine('run')",
      '  $worker.StandardInput.Close()',
      `  $timedOut = !$worker.WaitForExit(${timeoutMs})`,
      '  $status = if ($timedOut) { 124 } else { $worker.ExitCode }',
      '} finally {',
      '  try {',
      '    if ($admitted) {',
      '      [OrcaVerificationJob]::StopAndWait($job)',
      '      $clean = $true',
      '      if (![System.Threading.Tasks.Task]::WaitAll([System.Threading.Tasks.Task[]] @($out, $err), 5000)) {',
      "        throw 'Verification output did not close.'",
      '      }',
      '    } elseif ($worker) { $worker.StandardInput.Close() }',
      '  } finally {',
      '    if ($job) { $job.Dispose() }',
      '    if ($worker) { $worker.Dispose() }',
      `    if (!$admitted -or $clean) { [Console]::Error.WriteLine("\`n${cleanupMarker}") }`,
      '  }',
      '}',
      "if ($timedOut) { [Console]::Error.WriteLine('Verification timed out.') }",
      'exit $status'
    ].join('\n')
  )
}
