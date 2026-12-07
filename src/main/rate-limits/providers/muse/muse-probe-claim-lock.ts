import { mkdir, open, readFile, unlink } from 'node:fs/promises'
import path from 'node:path'

export type MuseProbeClaimResult =
  | { acquired: true; release: () => Promise<void> }
  | { acquired: false; retryAtMs?: number }

function claimLockPath(stateDir: string, accountKey: string): string {
  return path.join(stateDir, `account-${accountKey}.lock`)
}

function parseLockExpiry(content: string): number | null {
  try {
    const parsed: unknown = JSON.parse(content)
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return null
    }
    const obj: Record<string, unknown> = Object.fromEntries(Object.entries(parsed))
    return typeof obj.expiresAtMs === 'number' && Number.isFinite(obj.expiresAtMs)
      ? obj.expiresAtMs
      : null
  } catch {
    return null
  }
}

function isFileExistsError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null || !('code' in error)) {
    return false
  }
  return error.code === 'EEXIST'
}

/**
 * Atomically claims exclusive cross-process ownership of a Muse account probe via `O_CREAT | O_EXCL`.
 * Prevents Desktop and `orcad` from concurrently launching duplicate quota-consuming turns.
 */
export async function acquireMuseProbeClaimLock(
  stateDir: string,
  accountKey: string,
  nowMs: number,
  ttlMs: number
): Promise<MuseProbeClaimResult> {
  const lockPath = claimLockPath(stateDir, accountKey)
  try {
    await mkdir(stateDir, { recursive: true })
  } catch {
    return { acquired: false }
  }

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const handle = await open(lockPath, 'wx')
      try {
        await handle.writeFile(
          JSON.stringify({ pid: process.pid, expiresAtMs: nowMs + ttlMs }),
          'utf8'
        )
      } finally {
        await handle.close()
      }
      let released = false
      return {
        acquired: true,
        release: async () => {
          if (released) {
            return
          }
          released = true
          await unlink(lockPath).catch(() => {})
        }
      }
    } catch (error) {
      if (!isFileExistsError(error)) {
        return { acquired: false }
      }
      const existingContent = await readFile(lockPath, 'utf8').catch(() => null)
      const expiresAtMs = existingContent !== null ? parseLockExpiry(existingContent) : null
      if (expiresAtMs !== null && expiresAtMs > nowMs) {
        return { acquired: false, retryAtMs: expiresAtMs }
      }
      // Expired or unreadable stale lock from an earlier crashed process; clear and retry once.
      await unlink(lockPath).catch(() => {})
    }
  }

  return { acquired: false }
}
