import {
  quoteWindowsArgumentLikeLibuv,
  quoteWindowsCmdArgument,
  validateWindowsCmdArguments
} from '@orca/process-host/windows-command-line'
import type { CommitMessagePlan } from '../../../shared/source-control/ai/generation/commit-message-plan'
import { quotePosixShell } from '../../../shared/shell/launch/shell-argument-quoting'
import { quotePowerShellLiteral } from '../../../shared/shell/launch/powershell-native-argument'
import { powerShellCommand } from './ssh-remote-powershell'

export function buildDoubaoModelProbeCommand(
  platform: NodeJS.Platform,
  cwd: string,
  plan: Pick<CommitMessagePlan, 'binary' | 'args' | 'env'>
): string {
  const env = Object.entries(plan.env ?? {})
  if (platform === 'win32') {
    validateWindowsCmdArguments(plan.args)
    const nativeArgs = plan.args.map(quoteWindowsArgumentLikeLibuv).join(' ')
    const cmdArgs = plan.args.map(quoteWindowsCmdArgument).join(' ')
    return powerShellCommand(
      [
        "$ErrorActionPreference = 'Stop'",
        ...env.map(
          ([key, value]) =>
            `[Environment]::SetEnvironmentVariable(${quotePowerShellLiteral(key)}, ${quotePowerShellLiteral(value)}, 'Process')`
        ),
        `$cli = Get-Command -Name ([WildcardPattern]::Escape(${quotePowerShellLiteral(plan.binary)})) -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1`,
        'if (!$cli) { exit 127 }',
        '$start = [Diagnostics.ProcessStartInfo]::new()',
        '$start.UseShellExecute = $false',
        `$start.WorkingDirectory = ${quotePowerShellLiteral(cwd)}`,
        '$start.FileName = $cli.Source',
        `$start.Arguments = ${quotePowerShellLiteral(nativeArgs)}`,
        "if ($cli.Source -match '\\.(cmd|bat)$') {",
        '  $start.FileName = [IO.Path]::Combine([Environment]::SystemDirectory, "cmd.exe")',
        '  $start.EnvironmentVariables["ORCA_DOUBAO_CLI"] = $cli.Source',
        `  $start.Arguments = ${quotePowerShellLiteral(`/d /v:off /s /c ""%ORCA_DOUBAO_CLI%" ${cmdArgs}"`)}`,
        '}',
        '$child = [Diagnostics.Process]::Start($start)',
        '$child.WaitForExit()',
        'exit $child.ExitCode'
      ].join('\n')
    )
  }
  // Resolve on the configured PATH before entering the workspace.
  return [
    ...env.map(([key, value]) => {
      if (!/^[a-zA-Z_][a-zA-Z_0-9]*$/.test(key)) {
        throw new Error('Invalid shell environment variable name.')
      }
      return `export ${quotePosixShell(`${key}=${value}`)} || exit 1`
    }),
    `cli=$(command -v ${quotePosixShell(plan.binary)}) || exit 127`,
    'case "$cli" in /*) ;; *) exit 127 ;; esac',
    `cd ${quotePosixShell(cwd)} && exec "$cli" ${plan.args.map(quotePosixShell).join(' ')}`
  ].join('\n')
}
