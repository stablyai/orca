import { mkdirSync, realpathSync, statSync } from 'node:fs'
import { mkdir, realpath, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { isRootLikePath } from '../providers/working-directory/path-safety'

// Folder names predate the generic probe naming; keep them so existing dirs are reused.
const HIDDEN_PROBE_CWD_DIR = 'rate-limit-pty-cwd'
const WSL_HIDDEN_PROBE_CWD_DIR = 'orca-rate-limit-pty-cwd'
// Concurrent probes whose spawn failed right before a sibling recreated the folder still retry once.
const CONCURRENT_RECOVERY_WINDOW_MS = 5_000

type CachedHiddenProbeCwd = {
  realCwd: string
  recoveredAt: number | null
}

// Memoized per resolved root target path so probes make zero sync fs calls after the first resolve.
const cachedHiddenProbeCwds = new Map<string, CachedHiddenProbeCwd>()
// Shared per vanished realCwd so concurrent probes failing on the same deleted folder all retry.
const inFlightRecoveries = new Map<string, Promise<string | null>>()

// Never let hidden Claude discovery start at a filesystem root; bound cwd to userData or tmpdir (runaway-cpu-hidden-usage-pty-design.md).
function resolveUserDataRoot(userDataPath?: string | null): string {
  const root = userDataPath?.trim() || process.env.ORCA_USER_DATA_PATH?.trim()
  if (root && !isRootLikePath(root)) {
    return root
  }
  return join(tmpdir(), 'orca-rate-limit-pty')
}

function targetHiddenProbeCwd(options?: { userDataPath?: string | null }): string {
  return join(resolveUserDataRoot(options?.userDataPath), HIDDEN_PROBE_CWD_DIR)
}

export function resolveHiddenProbeCwd(options?: { userDataPath?: string | null }): string {
  const cwd = targetHiddenProbeCwd(options)
  const cached = cachedHiddenProbeCwds.get(cwd)
  if (cached !== undefined) {
    return cached.realCwd
  }
  mkdirSync(cwd, { recursive: true })
  const realCwd = realpathSync(cwd)
  if (isRootLikePath(realCwd) || !statSync(realCwd).isDirectory()) {
    throw new Error(`Hidden probe cwd is not a safe directory: ${realCwd}`)
  }
  cachedHiddenProbeCwds.set(cwd, { realCwd, recoveredAt: null })
  return realCwd
}

export function invalidateHiddenProbeCwd(options?: { userDataPath?: string | null }): void {
  if (options === undefined) {
    cachedHiddenProbeCwds.clear()
    return
  }
  cachedHiddenProbeCwds.delete(targetHiddenProbeCwd(options))
}

function isSpawnEnoentError(error: unknown): boolean {
  let current: unknown = error
  for (let depth = 0; depth < 4 && typeof current === 'object' && current !== null; depth++) {
    if (
      ('code' in current && current.code === 'ENOENT') ||
      ('providerLaunchFolderMissing' in current && current.providerLaunchFolderMissing === true)
    ) {
      return true
    }
    current = 'cause' in current ? current.cause : null
  }
  return false
}

function findCachedHiddenProbeCwd(
  cwd: string
): { targetCwd: string; entry: CachedHiddenProbeCwd } | null {
  for (const [targetCwd, entry] of cachedHiddenProbeCwds) {
    if (entry.realCwd === cwd) {
      return { targetCwd, entry }
    }
  }
  return null
}

async function isDirectoryPresent(dirPath: string): Promise<boolean> {
  try {
    return (await stat(dirPath)).isDirectory()
  } catch {
    return false
  }
}

export async function resolveHiddenProbeCwdAsync(options?: {
  userDataPath?: string | null
}): Promise<string> {
  const cwd = targetHiddenProbeCwd(options)
  const cached = cachedHiddenProbeCwds.get(cwd)
  if (cached) {
    return cached.realCwd
  }
  const realCwd = await ensureSafeHiddenProbeCwdAsync(cwd)
  if (!cachedHiddenProbeCwds.has(cwd)) {
    cachedHiddenProbeCwds.set(cwd, { realCwd, recoveredAt: null })
  }
  return realCwd
}

async function ensureSafeHiddenProbeCwdAsync(cwd: string): Promise<string> {
  await mkdir(cwd, { recursive: true })
  const realCwd = await realpath(cwd)
  if (isRootLikePath(realCwd) || !(await stat(realCwd)).isDirectory()) {
    throw new Error(`Hidden probe cwd is not a safe directory: ${realCwd}`)
  }
  return realCwd
}

/** Recreates a cached hidden probe folder after a spawn ENOENT if it vanished (e.g. tmpdir cleanup). */
export async function recoverHiddenProbeCwd(
  cwd: string | undefined,
  error: unknown
): Promise<string | null> {
  if (!cwd || !isSpawnEnoentError(error)) {
    return null
  }
  const existingInFlight = inFlightRecoveries.get(cwd)
  if (existingInFlight) {
    return existingInFlight
  }
  const match = findCachedHiddenProbeCwd(cwd)
  if (!match) {
    return null
  }
  if (await isDirectoryPresent(cwd)) {
    const concurrent = inFlightRecoveries.get(cwd)
    if (concurrent) {
      return concurrent
    }
    const latest = cachedHiddenProbeCwds.get(match.targetCwd)
    if (
      latest?.recoveredAt !== null &&
      latest !== undefined &&
      performance.now() - latest.recoveredAt < CONCURRENT_RECOVERY_WINDOW_MS
    ) {
      return latest.realCwd
    }
    return null
  }
  const concurrent = inFlightRecoveries.get(cwd)
  if (concurrent) {
    return concurrent
  }
  cachedHiddenProbeCwds.delete(match.targetCwd)
  const recovery = (async (): Promise<string> => {
    try {
      const realCwd = await ensureSafeHiddenProbeCwdAsync(match.targetCwd)
      cachedHiddenProbeCwds.set(match.targetCwd, { realCwd, recoveredAt: performance.now() })
      return realCwd
    } finally {
      inFlightRecoveries.delete(cwd)
    }
  })()
  inFlightRecoveries.set(cwd, recovery)
  return recovery
}

/** Runs an async probe and retries once if a cached hidden probe cwd vanished before spawn. */
export async function withHiddenProbeCwdRecovery<T>(
  cwd: string | undefined,
  run: (cwd: string | undefined) => Promise<T>,
  options?: { signal?: AbortSignal; canRetry?: () => boolean }
): Promise<T> {
  try {
    return await run(cwd)
  } catch (error) {
    if ((options?.canRetry?.() ?? true) && !options?.signal?.aborted) {
      const recoveredCwd = await recoverHiddenProbeCwd(cwd, error)
      if (recoveredCwd !== null) {
        return run(recoveredCwd)
      }
    }
    throw error
  }
}

export function getHiddenProbeWslCwdSetupCommands(): string[] {
  return [
    `orca_rate_limit_cwd="\${TMPDIR:-/tmp}/${WSL_HIDDEN_PROBE_CWD_DIR}"`,
    'mkdir -p "$orca_rate_limit_cwd"',
    'cd "$orca_rate_limit_cwd"'
  ]
}
