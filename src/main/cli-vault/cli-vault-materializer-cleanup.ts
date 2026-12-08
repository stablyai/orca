import { lstat, readdir } from 'node:fs/promises'
import path from 'node:path'
import { CLI_VAULT_MAX_TIMEOUT_MS } from '../../shared/cli-vault/cli-vault-types'
import { isSafeVaultRelativePath } from './cli-vault-file'
import { isErrnoCode, isSafeSingleEntryName } from './cli-vault-materializer-io'
import {
  shredDirectory,
  zeroAndRemoveFile,
  type SecureDeleteResult,
  type ShredDirectoryResult
} from './cli-vault-materializer-shred'

const RETRY_DELAY_MS = 15_000
const ORPHAN_MAX_AGE_MS = CLI_VAULT_MAX_TIMEOUT_MS + 60_000
const EPHEMERAL_DIR_PREFIX = 'orca-clivault-'
const PID_PREFIX_RE = /^orca-clivault-(\d+)-/

export type ApprovedBaseIdentity = {
  realBase: string
  dev: number
  ino: number
}

type PendingCleanupEntry = {
  allowedBaseDir: string
  baseIdentity: ApprovedBaseIdentity | null
}

const pendingCleanupDirs = new Map<string, PendingCleanupEntry>()
let retryTimer: NodeJS.Timeout | null = null

export function markPendingCleanupDir(
  dirPath: string,
  allowedBaseDir: string,
  baseIdentity: ApprovedBaseIdentity | null = null
): void {
  const existing = pendingCleanupDirs.get(dirPath)
  if (!existing) {
    pendingCleanupDirs.set(dirPath, { allowedBaseDir, baseIdentity })
  } else if (!existing.baseIdentity && baseIdentity) {
    existing.baseIdentity = baseIdentity
  }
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
  return [...pendingCleanupDirs.keys()]
}

export async function retryPendingCliVaultCleanups(): Promise<ShredDirectoryResult[]> {
  const results: ShredDirectoryResult[] = []
  for (const [dir, entry] of Array.from(pendingCleanupDirs.entries())) {
    results.push(await shredDirectory(dir, entry.allowedBaseDir, entry.baseIdentity ?? undefined))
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

export async function secureDeleteHostCredentialFiles(
  rootDir: string,
  relPaths: readonly string[]
): Promise<SecureDeleteResult> {
  let info
  try {
    info = await lstat(rootDir)
  } catch (error) {
    if (isErrnoCode(error, 'ENOENT')) {
      return { removedAll: true, remainingPaths: [], unwipedPaths: [] }
    }
    return { removedAll: false, remainingPaths: [rootDir], unwipedPaths: [] }
  }
  if (info.isSymbolicLink()) {
    await zeroAndRemoveFile(rootDir, path.dirname(rootDir))
    return {
      removedAll: false,
      remainingPaths: [rootDir],
      unwipedPaths: [rootDir],
      symlinkedRoot: true
    }
  }
  if (info.isFile()) {
    const res = await zeroAndRemoveFile(rootDir, path.dirname(rootDir))
    const unwipedPaths = res.removed && !res.zeroed ? [rootDir] : []
    return { removedAll: res.removed, remainingPaths: res.removed ? [] : [rootDir], unwipedPaths }
  }
  const remainingPaths: string[] = []
  const unwipedPaths: string[] = []
  for (const rel of relPaths) {
    if (!isSafeVaultRelativePath(rel)) {
      continue
    }
    const target = path.join(rootDir, ...rel.split('/'))
    const res = await zeroAndRemoveFile(target, rootDir)
    if (!res.removed) {
      remainingPaths.push(rel)
    } else if (!res.zeroed) {
      unwipedPaths.push(rel)
    }
  }
  return { removedAll: remainingPaths.length === 0, remainingPaths, unwipedPaths }
}
