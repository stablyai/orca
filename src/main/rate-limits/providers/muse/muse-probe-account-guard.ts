import { randomUUID } from 'node:crypto'
import { mkdir, readdir, rmdir, stat, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'

const GUARD_RETRY_LIMIT = 40
const GUARD_RETRY_DELAY_MS = 10
const GUARD_STALE_MS = 15_000

function claimGuardDir(stateDir: string, accountKey: string): string {
  return path.join(stateDir, `account-${accountKey}.lock.guard`)
}

export function errorCode(error: unknown): string | null {
  if (typeof error !== 'object' || error === null || !('code' in error)) {
    return null
  }
  return typeof error.code === 'string' ? error.code : null
}

export function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false
  }
  if (pid === process.pid) {
    return true
  }
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return errorCode(error) === 'EPERM'
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms)
  })
}

export async function withMuseProbeAccountGuard<T>(
  stateDir: string,
  accountKey: string,
  fn: () => Promise<T>
): Promise<{ ok: true; value: T } | { ok: false }> {
  const guardDir = claimGuardDir(stateDir, accountKey)
  try {
    await mkdir(stateDir, { recursive: true })
  } catch {
    return { ok: false }
  }
  for (let attempt = 0; attempt < GUARD_RETRY_LIMIT; attempt += 1) {
    try {
      await mkdir(guardDir)
      const ownerPath = path.join(guardDir, `${process.pid}-${randomUUID()}`)
      let published = false
      try {
        await writeFile(ownerPath, '', { flag: 'wx' })
        published = true
        return { ok: true, value: await fn() }
      } finally {
        const removed = await unlink(ownerPath).then(
          () => true,
          () => false
        )
        if (removed || !published) {
          await rmdir(guardDir).catch(() => {})
        }
      }
    } catch (error) {
      if (errorCode(error) !== 'EEXIST') {
        return { ok: false }
      }
      const entries = await readdir(guardDir).catch(() => [])
      if (entries.length === 1) {
        const match = /^(\d+)-[0-9a-f-]{36}$/.exec(entries[0])
        const ownerPath = path.join(guardDir, entries[0])
        const ownerStat = match ? await stat(ownerPath).catch(() => null) : null
        if (
          match &&
          ownerStat &&
          Date.now() - ownerStat.mtimeMs > GUARD_STALE_MS &&
          !isProcessAlive(Number(match[1])) &&
          (await unlink(ownerPath).then(
            () => true,
            () => false
          ))
        ) {
          await rmdir(guardDir).catch(() => {})
          continue
        }
      }
      await sleep(GUARD_RETRY_DELAY_MS)
    }
  }
  return { ok: false }
}
