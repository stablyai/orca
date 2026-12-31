import type { GitAdmissionTier } from '#shared/rpc-contract/source-control/git-admission-tier-params'
import { gitExecFileAsync } from '../../../git/command-runner/git-exec-file'
import {
  CHECKPOINT_IDENTITY_GIT_ENV,
  PATHSPEC_MODE_RESET_GIT_ENV
} from '../../../git/command-runner/git-environment/git-process-env'
import { parseWslPath } from '../../../wsl/filesystem/unc-path-access'

export const CHECKPOINT_REFS_PREFIX = 'refs/orca/checkpoints'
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

/**
 * For `git status`: with the cache, it warns about a folder it can't open only once. Not for
 * `git add`, which never uses the cache but would drop it from the index of a changed submodule.
 */
export const NO_UNTRACKED_CACHE = ['-c', 'core.untrackedCache=false'] as const

export const CHECKPOINT_IDENTITY_ENV: NodeJS.ProcessEnv = CHECKPOINT_IDENTITY_GIT_ENV

export type CheckpointGitTarget = {
  cwd: string
  wslDistro?: string | null
  signal?: AbortSignal
  timeoutMs?: number
  admissionTier?: GitAdmissionTier
  /** Background pass only: a branch switch during a real capture could mix two branches in one checkpoint. */
  privateIndexOnly?: boolean
  /** Settle only once each Git child has exited, so stopping also frees the folder on Windows. */
  terminationBarrier?: boolean
  /** Observes child exit without blocking settlement; lets capture retry scratch removal after exit. */
  onChildTermination?: (ended: Promise<void>) => void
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
    terminationGraceMs?: number
  } = {}
): Promise<CheckpointGitResult> {
  const wslDistro = checkpointWslDistro(target.cwd, target.wslDistro)
  let childEnded: Promise<void> | undefined
  try {
    const result = await gitExecFileAsync([...args], {
      cwd: target.cwd,
      ...(wslDistro ? { wslDistro } : {}),
      ...(target.signal ? { signal: target.signal } : {}),
      ...(target.timeoutMs !== undefined ? { timeout: target.timeoutMs } : {}),
      env: options.env ?? buildCheckpointEnv(),
      wslCheckpointIdentity: args[0] === 'commit-tree',
      ...(target.privateIndexOnly ? { privateIndexOnly: true } : {}),
      ...(options.stdin !== undefined ? { stdin: options.stdin } : {}),
      ...(options.maxBuffer !== undefined ? { maxBuffer: options.maxBuffer } : {}),
      ...(options.terminationBarrier
        ? { terminationBarrier: process.platform === 'win32' ? true : 'wait-for-posix-group' }
        : {}),
      ...(options.terminationGraceMs !== undefined
        ? { terminationGraceMs: options.terminationGraceMs }
        : {}),
      // Observed rather than passed on as a barrier, which would start Git on the main thread.
      ...(target.terminationBarrier || target.onChildTermination
        ? {
            observeChildTermination: (ended) => {
              if (target.terminationBarrier) {
                childEnded = ended
              }
              target.onChildTermination?.(ended)
            }
          }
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
  } finally {
    await childEnded
  }
}

function quoteGitAlternatePath(value: string): string {
  if (!/["\\\n\r\t:;]/.test(value)) {
    return value
  }
  const escaped = value.replaceAll('\\', '\\\\').replaceAll('"', '\\"')
  return `"${escaped}"`
}

/** Git writes new objects to `privateObjects` and still reads those in `sharedObjects`. */
export function privateObjectsEnv(privateObjects: string, sharedObjects: string) {
  const alternate = quoteGitAlternatePath(sharedObjects)
  return {
    GIT_OBJECT_DIRECTORY: privateObjects,
    GIT_QUARANTINE_PATH: privateObjects,
    GIT_ALTERNATE_OBJECT_DIRECTORIES: alternate.startsWith('"') ? alternate : `"${alternate}"`
  }
}

export function buildCheckpointEnv(overrides: NodeJS.ProcessEnv = {}): NodeJS.ProcessEnv {
  return { ...process.env, ...PATHSPEC_MODE_RESET_GIT_ENV, ...overrides }
}
