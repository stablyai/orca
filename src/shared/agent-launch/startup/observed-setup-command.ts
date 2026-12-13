import { quotePosixShell } from '../../shell/launch/shell-argument-quoting'
import { encodePowerShellCommand } from '../../shell/launch/powershell-command-encoding'
import {
  resolveSetupRunnerCommand,
  type SetupRunnerCommandPlatform,
  type SetupRunnerShell
} from './setup-runner-command'
import { setupCompletionMarkerPrefix } from './setup-completion-marker'

const WINDOWS_SETUP_RUNNER_ENV = 'ORCA_SETUP_RUNNER_PATH'

/** The setup runner wrapped so it prints `<marker><exit status>` when it ends, for the runtime to observe. */
export function buildObservedSetupCommand(
  runnerScriptPath: string,
  platform: SetupRunnerCommandPlatform,
  completionToken: string,
  // Preserve runner shell selection so WSL drive paths stay /mnt/c rather than Git Bash /c.
  shell?: SetupRunnerShell
): { command: string; env?: Record<string, string> } {
  const resolution = resolveSetupRunnerCommand(runnerScriptPath, platform, shell)
  if (resolution.shell === 'windows') {
    const script = [
      `$runner = $env:${WINDOWS_SETUP_RUNNER_ENV}`,
      '& $runner',
      '$succeeded = $?',
      '$status = $LASTEXITCODE',
      'if ($null -eq $status) { $status = if ($succeeded) { 0 } else { 1 } }',
      `Write-Output ('${setupCompletionMarkerPrefix(completionToken)}' + $status)`,
      'exit $status'
    ].join('; ')
    return {
      command: `powershell.exe -NoLogo -NoProfile -NonInteractive -EncodedCommand ${encodePowerShellCommand(script)}`,
      env: { [WINDOWS_SETUP_RUNNER_ENV]: resolution.runnerScriptPathForShell }
    }
  }

  // Why no `( … )`: this is typed into the user's line editor, where autopair widgets corrupt it (#18059).
  const script = [
    resolution.command,
    'status=$?',
    `printf '\\n${setupCompletionMarkerPrefix(completionToken)}%s\\n' "$status"`,
    'exit "$status"'
  ].join('; ')
  // Why not `-l`: /etc/profile reorders or resets PATH, so setup would find other tools than the terminal does.
  return { command: `bash -c ${quotePosixShell(script)}` }
}
