/**
 * Git reads for the check of a worktree in a distro. A missed answer would read as "no uncommitted
 * changes", so anything but a complete, silent success throws. Never starts the distro.
 */
import { GIT_READ_TIMEOUT_MS } from '#shared/git/commands/git-command-timeout'
import { UNTRANSLATED_GIT_OUTPUT_ENV } from '#shared/git/commands/git-output-locale'
import { GIT_DISABLE_FSMONITOR_CONFIG_ARGS } from '#shared/git/compatibility/git-background-fsmonitor-args'
import { buildPosixStdoutFence } from '#shared/shell/launch/posix-stdout-fence'
import { quotePosixShell } from '#shared/shell/launch/shell-argument-quoting'
import { buildWslCapturedLoginShellCommand } from '#shared/shell/wsl/wsl-login-shell-command'
import { sliceAtCodeUnitLimit } from '#shared/text/surrogate-safe-text-slice'
import { PATHSPEC_MODE_RESET_GIT_ENV } from '../../../git/command-runner/git-environment/git-process-env'
import {
  getWslGitReadEnvironment,
  peekWslGitReadEnvironment,
  type WslGitReadEnvironment
} from '../../../git/command-runner/host-routing/wsl-git-read-environment'
import { isWslDistroRunning } from '../../discovery/wsl-background-distro-gate'
import { hasCompleteStdoutFence } from '../../execution/wsl-guest-environment'
import { runWslProcess, type WslResult } from '../../execution/wsl-runner'

// A large checkout lists every file; 100,000 files take about 15 MB.
const MAX_OUTPUT_BYTES = 128 * 1024 * 1024
const MAX_MESSAGE_LENGTH = 300
const FOLDER_VARIABLE = 'ORCA_WORKTREE_FOLDER'
const GIT_PRINTED_AN_ERROR = 97
/** What follows on stderr is Git's, not the profile's. */
const GIT_MESSAGE_MARKER = '__ORCA_GIT_MESSAGE__'

const GIT_ENV = Object.entries({
  ...UNTRANSLATED_GIT_OUTPUT_ENV,
  ...PATHSPEC_MODE_RESET_GIT_ENV,
  GIT_OPTIONAL_LOCKS: '0',
  GIT_TERMINAL_PROMPT: '0'
})
  .map(([name, value]) => `${name}=${quotePosixShell(value)}`)
  .join(' ')

class DistroGitUnreadable extends Error {
  constructor(
    why: string,
    /** Git's own error or warning, for the user. */
    readonly gitMessage: string | null
  ) {
    super(`distro_worktree_git_unreadable: ${why}`)
  }
}

export const distroGitMessage = (error: unknown): string | null =>
  error instanceof DistroGitUnreadable ? error.gitMessage : null

export async function readDistroWorktreeGit(
  distro: string,
  args: readonly string[],
  linuxPath: string,
  run: typeof runWslProcess = runWslProcess,
  findEnvironment: typeof loginGitEnvironment = loginGitEnvironment
): Promise<string> {
  const read = async (
    environment: WslGitReadEnvironment | null
  ): Promise<{ output: string | null; result: WslResult }> => {
    const script = gitScript(environment?.gitPath ?? 'git', args)
    const captured = environment
      ? buildPosixStdoutFence(script, 'WSL')
      : buildWslCapturedLoginShellCommand(script)
    const result = await run({
      distro,
      program: 'env',
      args: [
        `${FOLDER_VARIABLE}=${linuxPath}`,
        ...(environment
          ? [`PATH=${environment.path}`, `HOME=${environment.home}`, '/bin/sh', '-c']
          : ['sh', '-lc']),
        captured.command
      ],
      loginPath: 'none',
      timeoutMs: GIT_READ_TIMEOUT_MS,
      maxOutputBytes: MAX_OUTPUT_BYTES,
      canStart: () => isWslDistroRunning(distro)
    })
    const isWhole =
      result.code === 0 &&
      !result.timedOut &&
      !result.outputTruncated &&
      hasCompleteStdoutFence(result.stdout, captured.beginMarker, captured.endMarker)
    return { output: isWhole ? captured.readStdout(result.stdout) : null, result }
  }
  const environment = await findEnvironment(distro)
  let answer = await read(environment)
  const { code, timedOut } = answer.result
  // The user's Git may need more of the login shell than its PATH and HOME.
  if (environment && code && code !== GIT_PRINTED_AN_ERROR && !timedOut) {
    answer = await read(null)
  }
  if (answer.output === null) {
    const { code, stderr, timedOut } = answer.result
    throw new DistroGitUnreadable(
      `${timedOut ? 'timed out' : `exit ${code}`}: ${stderr.trim().slice(-2_000)}`,
      firstGitMessage(stderr)
    )
  }
  return answer.output
}

/**
 * The PATH and HOME of the user's login shell, read once: a slow profile isn't run for every read.
 * Null when that shell sets more than these for Git (`XDG_CONFIG_HOME`, `GIT_*`), or can't tell.
 */
async function loginGitEnvironment(distro: string): Promise<WslGitReadEnvironment | null> {
  const known = peekWslGitReadEnvironment(distro)
  if (known) {
    return known
  }
  return (await isWslDistroRunning(distro))
    ? getWslGitReadEnvironment(distro).catch(() => null)
    : null
}

/**
 * `command` skips a `git` function of the user's that may hide errors. Without the repo's file monitor
 * Git looks at every file itself, and Git before 2.36 doesn't warn about the built-in one it lacks.
 */
const gitScript = (git: string, args: readonly string[]): string =>
  [
    `{ orca_errors=$(${GIT_ENV} command ${quotePosixShell(git)} -C "$${FOLDER_VARIABLE}" ${[...GIT_DISABLE_FSMONITOR_CONFIG_ARGS, ...args].map(quotePosixShell).join(' ')} 2>&1 >&3 3>&-); } 3>&1`,
    'orca_code=$?',
    'if [ -n "$orca_errors" ]; then',
    `  printf '%s\\n' ${GIT_MESSAGE_MARKER} "$orca_errors" >&2`,
    `  [ "$orca_code" -ne 0 ] || orca_code=${GIT_PRINTED_AN_ERROR}`,
    'fi',
    '(exit "$orca_code")'
  ].join('\n')

function firstGitMessage(stderr: string): string | null {
  const start = stderr.lastIndexOf(`${GIT_MESSAGE_MARKER}\n`)
  if (start === -1) {
    return null
  }
  const lines = stderr
    .slice(start + GIT_MESSAGE_MARKER.length)
    .split(/[\r\n]+/)
    .map((line) => line.replace(/\p{Cc}+/gu, ' ').trim())
    .filter(Boolean)
  const line =
    lines.find((text) => /^(fatal|error):/.test(text)) ??
    lines.find((text) => text.startsWith('warning:')) ??
    lines[0]
  if (!line) {
    return null
  }
  const cut = sliceAtCodeUnitLimit(line, MAX_MESSAGE_LENGTH)
  return cut === line ? line : `${cut}…`
}
