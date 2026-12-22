import { stat } from 'node:fs/promises'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'
import { isMissingCommandBinaryError } from '../process-capture/exec-error'

const MAX_KNOWN_MISSING_CWDS = 256
// Remember missing folders in memory to avoid a failing Git spawn on every sweep.
const knownMissingCwds = new Set<string>()

type GitCwdOptions = { cwd?: string; wslDistro?: string; signal?: AbortSignal }

// Cache native absence only; unreachable WSL/UNC paths do not prove deletion.
function recordableCwd({ cwd, wslDistro }: GitCwdOptions): string | null {
  const routesThroughWsl = process.platform === 'win32' && Boolean(wslDistro)
  return cwd && !routesThroughWsl && !/^[\\/]{2}/.test(cwd) ? cwd : null
}

// Match spawn chdir semantics: stat follows symlinked roots.
function isCwdAbsent(cwd: string): Promise<boolean> {
  return stat(cwd).then(() => false, isDefinitiveAbsence)
}

async function confirmMissingCwd(
  error: unknown,
  cwd: string,
  signal?: AbortSignal
): Promise<boolean> {
  if (!isMissingCommandBinaryError(error) || signal?.aborted) {
    return false
  }
  if (knownMissingCwds.has(cwd)) {
    return true
  }
  if (!(await isCwdAbsent(cwd))) {
    return false
  }
  // Recheck after stat so concurrent failures record and warn once.
  if (knownMissingCwds.has(cwd)) {
    return true
  }
  knownMissingCwds.add(cwd)
  if (knownMissingCwds.size > MAX_KNOWN_MISSING_CWDS) {
    knownMissingCwds.delete(knownMissingCwds.values().next().value ?? cwd)
  }
  console.warn('[git] repository folder missing; skipping Git there until it returns:', cwd)
  return true
}

// Keep the spawn fields callers match on; a bare `spawn git ENOENT` reads as Git not installed.
const REPOSITORY_FOLDER_NOT_FOUND = 'Repository folder not found: '

function repositoryFolderNotFound(cwd: string, spawnFailure: unknown): Error {
  return Object.assign(new Error(`${REPOSITORY_FOLDER_NOT_FOUND}${cwd}`), spawnFailure)
}

/** Git's spawn fields alone cannot tell a missing folder from a missing Git binary. */
export function isRepositoryFolderNotFound(error: unknown): boolean {
  return error instanceof Error && error.message.startsWith(REPOSITORY_FOLDER_NOT_FOUND)
}

/** Answers a known-missing native cwd without starting Git; healthy repos pay one Set lookup. */
export function runUnlessGitCwdKnownMissing<T>(
  options: GitCwdOptions,
  run: () => Promise<T>
): Promise<T> {
  const cwd = recordableCwd(options)
  if (!cwd) {
    return run()
  }
  const runAndNote = (): Promise<T> =>
    run().catch(async (error: unknown) => {
      if (await confirmMissingCwd(error, cwd, options.signal)) {
        throw repositoryFolderNotFound(cwd, error)
      }
      throw error
    })
  if (!knownMissingCwds.has(cwd)) {
    return runAndNote()
  }
  return waitForPromiseWithSignal(isCwdAbsent(cwd), options.signal).then((absent) => {
    if (!absent) {
      knownMissingCwds.delete(cwd)
      return runAndNote()
    }
    throw repositoryFolderNotFound(cwd, {
      code: 'ENOENT',
      syscall: 'spawn git',
      path: 'git',
      stdout: '',
      stderr: ''
    })
  })
}
