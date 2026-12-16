import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false
  }
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    const code = typeof error === 'object' && error !== null && 'code' in error ? error.code : null
    return code === 'EPERM'
  }
}

/** Serializes bundle copy publication across concurrent processes via an atomic lock directory. */
export async function withMacBundlePublishLock<T>(
  lockDir: string,
  signal: AbortSignal,
  fn: () => Promise<T>,
  timeoutMs = 15_000
): Promise<T> {
  const ownerFile = join(lockDir, 'owner.pid')
  const deadline = Date.now() + timeoutMs
  let acquired = false
  while (!acquired) {
    if (signal.aborted) {
      throw new Error('Aborted while waiting for macOS bundle publish lock')
    }
    try {
      await mkdir(lockDir, { mode: 0o700 })
      await writeFile(ownerFile, `${process.pid}\n`, { mode: 0o600 }).catch(() => {})
      acquired = true
      break
    } catch (error) {
      const code =
        typeof error === 'object' && error !== null && 'code' in error ? error.code : null
      if (code !== 'EEXIST') {
        throw error
      }
      const ownerRaw = await readFile(ownerFile, 'utf8').catch(() => '')
      const ownerPid = Number.parseInt(ownerRaw.trim(), 10)
      if (Number.isInteger(ownerPid) && ownerPid > 0 && !isProcessAlive(ownerPid)) {
        await rm(lockDir, { recursive: true, force: true }).catch(() => {})
        continue
      }
      if (Date.now() >= deadline) {
        // Recover from a stale lock whose owner file was never written or whose holder hung.
        await rm(lockDir, { recursive: true, force: true }).catch(() => {})
        await mkdir(lockDir, { mode: 0o700 })
        await writeFile(ownerFile, `${process.pid}\n`, { mode: 0o600 }).catch(() => {})
        acquired = true
        break
      }
      await new Promise((r) => setTimeout(r, 40))
    }
  }
  try {
    return await fn()
  } finally {
    await rm(lockDir, { recursive: true, force: true }).catch(() => {})
  }
}
