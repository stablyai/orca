/**
 * Git reads for the check of a worktree in a distro. A missed answer would read as "no uncommitted
 * changes", so anything but a complete, silent success throws. Never starts the distro.
 */
import { GIT_READ_TIMEOUT_MS } from '#shared/git/commands/git-command-timeout'
import { UNTRANSLATED_GIT_OUTPUT_ENV } from '#shared/git/commands/git-output-locale'
import { quotePosixShell } from '#shared/shell/launch/shell-argument-quoting'
import { buildWslCapturedLoginShellCommand } from '#shared/shell/wsl/wsl-login-shell-command'
import { PATHSPEC_MODE_RESET_GIT_ENV } from '../../../git/command-runner/git-environment/git-process-env'
import { isWslDistroRunning } from '../../discovery/wsl-background-distro-gate'
import { hasCompleteStdoutFence } from '../../execution/wsl-guest-environment'
import { runWslProcess } from '../../execution/wsl-runner'

// A large checkout lists every file; 100,000 files take about 15 MB.
const MAX_OUTPUT_BYTES = 128 * 1024 * 1024
const FOLDER_VARIABLE = 'ORCA_WORKTREE_FOLDER'
const GIT_PRINTED_AN_ERROR = 97

const GIT_ENV = Object.entries({
  ...UNTRANSLATED_GIT_OUTPUT_ENV,
  ...PATHSPEC_MODE_RESET_GIT_ENV,
  GIT_OPTIONAL_LOCKS: '0',
  GIT_TERMINAL_PROMPT: '0'
})
  .map(([name, value]) => `${name}=${quotePosixShell(value)}`)
  .join(' ')

export async function readDistroWorktreeGit(
  distro: string,
  args: readonly string[],
  linuxPath: string,
  run: typeof runWslProcess = runWslProcess
): Promise<string> {
  // The login shell, as its PATH, XDG_CONFIG_HOME and GIT_* decide which Git and settings the user has.
  // Git's own errors are told apart from what the user's profile prints.
  const captured = buildWslCapturedLoginShellCommand(
    [
      `{ orca_errors=$(${GIT_ENV} 'git' -C "$${FOLDER_VARIABLE}" ${args.map(quotePosixShell).join(' ')} 2>&1 >&3 3>&-); } 3>&1`,
      'orca_code=$?',
      'if [ -n "$orca_errors" ]; then',
      `  printf '%s\\n' "$orca_errors" >&2`,
      `  [ "$orca_code" -ne 0 ] || orca_code=${GIT_PRINTED_AN_ERROR}`,
      'fi',
      '(exit "$orca_code")'
    ].join('\n')
  )
  const result = await run({
    distro,
    program: 'env',
    args: [`${FOLDER_VARIABLE}=${linuxPath}`, 'sh', '-lc', captured.command],
    loginPath: 'none',
    timeoutMs: GIT_READ_TIMEOUT_MS,
    maxOutputBytes: MAX_OUTPUT_BYTES,
    canStart: () => isWslDistroRunning(distro)
  })
  const output = captured.readStdout(result.stdout)
  if (
    result.code !== 0 ||
    result.timedOut ||
    result.outputTruncated ||
    output === null ||
    !hasCompleteStdoutFence(result.stdout, captured.beginMarker, captured.endMarker)
  ) {
    const why = result.timedOut ? 'timed out' : `exit ${result.code}`
    throw new Error(`distro_worktree_git_unreadable: ${why}: ${result.stderr.trim().slice(-2_000)}`)
  }
  return output
}
