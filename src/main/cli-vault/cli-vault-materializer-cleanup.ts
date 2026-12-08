import { lstat, readdir } from 'node:fs/promises'
import path from 'node:path'
import { CLI_VAULT_MAX_TIMEOUT_MS } from '../../shared/cli-vault/cli-vault-types'
import { isErrnoCode, isSafeSingleEntryName } from './cli-vault-materializer-io'
import { shredDirectory, type ShredDirectoryResult } from './cli-vault-materializer-shred'

const RETRY_DELAY_MS = 15_000
const ORPHAN_MAX_AGE_MS = CLI_VAULT_MAX_TIMEOUT_MS + 60_000
const EPHEMERAL_DIR_PREFIX = 'orca-clivault-'
const PID_PREFIX_RE = /^orca-clivault-(\d+)-/

const pendingCleanupDirs = new Set<string>()
let retryTimer: NodeJS.Timeout | null = null

export function markPendingCleanupDir(dirPath: string): void {
  pendingCleanupDirs.add(dirPath)
  if (retryTimer) {
    return
  }
  retryTimer = setTimeout(() => {
    retryTimer = null
    void retryPendingCliVaultCleanups()
  }, RETRY_DELAY_MS)
  retryTimer.unref?.()
}

export function clearPendingCleanupDir(dirPath: string): void {
  pendingCleanupDirs.delete(dirPath)
}

export function getPendingCliVaultCleanupDirs(): string[] {
  return [...pendingCleanupDirs]
}

export async function retryPendingCliVaultCleanups(): Promise<ShredDirectoryResult[]> {
  const results: ShredDirectoryResult[] = []
  for (const dir of Array.from(pendingCleanupDirs)) {
    results.push(await shredDirectory(dir, dir))
  }
  return results
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return !isErrnoCode(error, 'ESRCH')
  }
}

/** Sweeps orphaned `orca-clivault-*` dirs left by crashed/restarted processes or prior failures. */
export async function sweepOrphanedCliVaultDirs(
  baseDirs: readonly string[],
  activeDirs: ReadonlySet<string>
): Promise<void> {
  const now = Date.now()
  const currentUid = typeof process.getuid === 'function' ? process.getuid() : null
  for (const baseDir of new Set(baseDirs)) {
    const entries = await readdir(baseDir, { withFileTypes: true }).catch(() => [])
    for (const entry of entries) {
      if (!entry.name.startsWith(EPHEMERAL_DIR_PREFIX) || !isSafeSingleEntryName(entry.name)) {
        continue
      }
      const fullPath = path.join(baseDir, entry.name)
      if (activeDirs.has(fullPath)) {
        continue
      }
      const st = await lstat(fullPath).catch(() => null)
      if (!st || st.isSymbolicLink() || !st.isDirectory()) {
        continue
      }
      if (currentUid !== null && st.uid !== currentUid) {
        continue
      }
      const pidMatch = PID_PREFIX_RE.exec(entry.name)
      const ownerPid = pidMatch ? Number(pidMatch[1]) : null
      const staleByAge = now - st.mtimeMs > ORPHAN_MAX_AGE_MS
      const ownerDead = ownerPid !== null && ownerPid !== process.pid && !isProcessAlive(ownerPid)
      if (ownerDead || staleByAge) {
        await shredDirectory(fullPath, baseDir)
      }
    }
  }
}
