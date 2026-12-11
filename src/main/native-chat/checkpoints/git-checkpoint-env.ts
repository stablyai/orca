import type { GitAdmissionTier } from '../../../shared/rpc-contract/source-control/git-admission-tier-params'
import { GIT_READ_TIMEOUT_MS } from '../../../shared/git/commands/git-command-timeout'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import { PATHSPEC_MODE_RESET_GIT_ENV } from '../../git/command-runner/git-environment/git-process-env'
import { parseWslPath } from '../../wsl/filesystem/unc-path-access'

export const CHECKPOINT_REFS_PREFIX = 'refs/orca/checkpoints'
export const DEFAULT_CHECKPOINT_GIT_TIMEOUT_MS = GIT_READ_TIMEOUT_MS
export const CHECKPOINT_GIT_TIMEOUT_MIN_MS = 1_000
export const CHECKPOINT_GIT_TIMEOUT_MAX_MS = 30 * 60_000
export const GIT_INDEX_LOCKED_DETAIL =
  'Git is busy in this workspace (.git/index.lock is held). Wait for the other Git operation to finish and try again.'

export const CHECKPOINT_INDEX_CONFIG = [
  '-c',
  'core.fsmonitor=false',
  '-c',
  'sparse.expectFilesOutsideOfPatterns=false',
  '-c',
  'core.splitIndex=false',
  '-c',
  'splitIndex.sharedIndexExpire=never',
  '-c',
  'core.ignorestat=false'
] as const

export const CHECKPOINT_IDENTITY_ENV: NodeJS.ProcessEnv = {
  GIT_AUTHOR_NAME: 'Orca',
  GIT_AUTHOR_EMAIL: 'orca@users.noreply.github.com',
  GIT_COMMITTER_NAME: 'Orca',
  GIT_COMMITTER_EMAIL: 'orca@users.noreply.github.com'
}

export type CheckpointGitTarget = {
  cwd: string
  wslDistro?: string | null
  signal?: AbortSignal
  timeoutMs?: number
  admissionTier?: GitAdmissionTier
}

export type CheckpointGitResult = {
  exitCode: number
  stdout: string
  stderr: string
}

export function checkpointLongPathsArgs(wslDistro?: string | null): readonly string[] {
  return process.platform === 'win32' && !wslDistro ? ['-c', 'core.longpaths=true'] : []
}

export function checkpointWslDistro(cwd: string, wslDistro?: string | null): string | undefined {
  return parseWslPath(cwd)?.distro ?? wslDistro ?? undefined
}

export function isGitIndexLockedError(error: unknown): boolean {
  const stderr =
    typeof error === 'object' && error !== null && 'stderr' in error
      ? String(error.stderr ?? '')
      : ''
  const message = error instanceof Error ? `${error.message} ${stderr}` : String(error)
  return /index\.lock|Unable to create '.*index\.lock'|Another git process seems to be running/i.test(
    message
  )
}

/** Bound every checkpoint Git subprocess (including write-classified commands like `read-tree`)
 *  when the caller omits `target.timeoutMs`; supports `ORCA_CHECKPOINT_GIT_TIMEOUT_MS` clamped to
 *  `[1_000, 1_800_000]` ms. */
export function resolveCheckpointGitTimeoutMs(
  explicitTimeoutMs?: number,
  env: NodeJS.ProcessEnv = process.env
): number {
  if (
    typeof explicitTimeoutMs === 'number' &&
    Number.isFinite(explicitTimeoutMs) &&
    explicitTimeoutMs > 0
  ) {
    return explicitTimeoutMs
  }
  const raw = env.ORCA_CHECKPOINT_GIT_TIMEOUT_MS?.trim()
  if (!raw) {
    return DEFAULT_CHECKPOINT_GIT_TIMEOUT_MS
  }
  const requested = Math.floor(Number(raw))
  const resolved = !Number.isFinite(requested)
    ? DEFAULT_CHECKPOINT_GIT_TIMEOUT_MS
    : Math.min(Math.max(requested, CHECKPOINT_GIT_TIMEOUT_MIN_MS), CHECKPOINT_GIT_TIMEOUT_MAX_MS)
  if (resolved !== requested) {
    const problem = !Number.isFinite(requested)
      ? 'is not a finite number'
      : `is outside [${CHECKPOINT_GIT_TIMEOUT_MIN_MS}, ${CHECKPOINT_GIT_TIMEOUT_MAX_MS}]ms`
    console.warn(
      `[git/checkpoint] ORCA_CHECKPOINT_GIT_TIMEOUT_MS="${raw}" ${problem}; using ${resolved}ms`
    )
  }
  return resolved
}

/** Run Git through Orca's command runner so admission, WSL routing, and timeouts apply uniformly. */
export async function runCheckpointGit(
  target: CheckpointGitTarget,
  args: readonly string[],
  options: {
    env?: NodeJS.ProcessEnv
    stdin?: string
    allowNonZeroExit?: boolean
    maxBuffer?: number
    terminationBarrier?: boolean
  } = {}
): Promise<CheckpointGitResult> {
  const wslDistro = checkpointWslDistro(target.cwd, target.wslDistro)
  try {
    const result = await gitExecFileAsync([...args], {
      cwd: target.cwd,
      ...(wslDistro ? { wslDistro } : {}),
      ...(target.signal ? { signal: target.signal } : {}),
      timeout: resolveCheckpointGitTimeoutMs(target.timeoutMs),
      env: options.env ?? buildCheckpointEnv(),
      ...(options.stdin !== undefined ? { stdin: options.stdin } : {}),
      ...(options.maxBuffer !== undefined ? { maxBuffer: options.maxBuffer } : {}),
      ...(options.terminationBarrier
        ? { terminationBarrier: process.platform === 'win32' ? true : 'wait-for-posix-group' }
        : {}),
      admissionTier: target.admissionTier ?? 'interactive'
    })
    return { exitCode: 0, stdout: result.stdout, stderr: result.stderr }
  } catch (error) {
    if (options.allowNonZeroExit && typeof error === 'object' && error !== null) {
      const code = 'code' in error ? error.code : undefined
      const stdout = 'stdout' in error ? error.stdout : undefined
      const stderr = 'stderr' in error ? error.stderr : undefined
      if (typeof code === 'number' && code > 0) {
        return {
          exitCode: code,
          stdout: typeof stdout === 'string' ? stdout : '',
          stderr: typeof stderr === 'string' ? stderr : ''
        }
      }
    }
    throw error
  }
}

export function quoteGitAlternatePath(value: string): string {
  if (!/["\\\n\r\t:;]/.test(value)) {
    return value
  }
  const escaped = value.replaceAll('\\', '\\\\').replaceAll('"', '\\"')
  return `"${escaped}"`
}

export function gitConfigEnv(
  baseEnv: NodeJS.ProcessEnv,
  key: string,
  value: string
): NodeJS.ProcessEnv {
  const rawCount = Number(baseEnv.GIT_CONFIG_COUNT ?? '0')
  const count = Number.isInteger(rawCount) && rawCount >= 0 ? rawCount : 0
  return {
    GIT_CONFIG_COUNT: String(count + 1),
    [`GIT_CONFIG_KEY_${count}`]: key,
    [`GIT_CONFIG_VALUE_${count}`]: value
  }
}

export function buildCheckpointEnv(overrides: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return { ...process.env, ...PATHSPEC_MODE_RESET_GIT_ENV, ...overrides }
}
