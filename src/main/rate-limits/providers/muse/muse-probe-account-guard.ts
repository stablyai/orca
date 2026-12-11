import { randomUUID } from 'node:crypto'
import {
  mkdir,
  readFile,
  readdir,
  rename,
  rm,
  rmdir,
  stat,
  unlink,
  writeFile
} from 'node:fs/promises'
import path from 'node:path'
import { readProcessStartTimeMs } from '../../../runtime/agent-session/ownership/agent-session-process-identity-probe'

const GUARD_RETRY_LIMIT = 40
const GUARD_RETRY_DELAY_MS = 10
const GUARD_STALE_MS = 15_000
const LINUX_PROCESS_IDENTITY = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}:\d+$/i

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
    return errorCode(error) !== 'ESRCH'
  }
}

export async function isProcessInstanceAlive(
  pid: number,
  startedAt: number | null,
  processIdentity: string | null = null,
  platform: NodeJS.Platform = process.platform,
  readIdentity = readLinuxProcessIdentity
): Promise<boolean> {
  if (!isProcessAlive(pid)) {
    return false
  }
  if (platform === 'linux') {
    // Legacy wall-clock timestamps cannot safely disprove a live Linux owner.
    if (processIdentity === null || !LINUX_PROCESS_IDENTITY.test(processIdentity)) {
      return true
    }
    const actual = await readIdentity(pid)
    return actual === null || actual === processIdentity
  }
  if (startedAt === null) {
    return true
  }
  const actual = await readProcessStartTimeMs(pid)
  return actual === null || actual === startedAt
}

export async function readLinuxProcessIdentity(pid: number): Promise<string | null> {
  try {
    const [stat, bootId] = await Promise.all([
      readFile(`/proc/${pid}/stat`, 'utf8'),
      readFile('/proc/sys/kernel/random/boot_id', 'utf8')
    ])
    const end = stat.lastIndexOf(') ')
    const ticks = end === -1 ? undefined : stat.slice(end + 2).split(' ')[19]
    const boot = bootId.trim()
    const identity = `${boot}:${ticks ?? ''}`
    return LINUX_PROCESS_IDENTITY.test(identity) ? identity : null
  } catch {
    return null
  }
}

const processStartTime =
  process.platform === 'linux'
    ? Promise.resolve(null)
    : readProcessStartTimeMs(process.pid).catch(() => null)
const processIdentity =
  process.platform === 'linux' ? readLinuxProcessIdentity(process.pid) : Promise.resolve(null)

export function currentProcessStartTime(): Promise<number | null> {
  return processStartTime
}

export function currentProcessIdentity(): Promise<string | null> {
  return processIdentity
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms)
  })
}

export async function withMuseProbeAccountGuard<T>(
  stateDir: string,
  accountKey: string,
  fn: () => Promise<T>,
  onContention?: () => void
): Promise<
  | { ok: true; value: T }
  | { ok: false; reason?: 'operation-failed' }
  | { ok: false; reason: 'release-failed'; value?: T; cleanup: Promise<void> }
> {
  const guardDir = claimGuardDir(stateDir, accountKey)
  const token = randomUUID()
  const stagingDir = `${guardDir}.${process.pid}-${token}.tmp`
  const ownerName = `${process.pid}-${token}`
  try {
    await mkdir(stateDir, { recursive: true })
    await mkdir(stagingDir)
    await writeFile(
      path.join(stagingDir, ownerName),
      JSON.stringify({ startedAt: await processStartTime, processIdentity: await processIdentity }),
      {
        flag: 'wx'
      }
    )
  } catch {
    await rm(stagingDir, { recursive: true, force: true }).catch(() => {})
    return { ok: false }
  }
  try {
    for (let attempt = 0; attempt < GUARD_RETRY_LIMIT; attempt += 1) {
      try {
        await rename(stagingDir, guardDir)
      } catch (error) {
        if (!['EEXIST', 'ENOTEMPTY', 'EPERM'].includes(errorCode(error) ?? '')) {
          return { ok: false }
        }
        const entries = await readdir(guardDir).catch(() => [])
        onContention?.()
        if (entries.length === 0) {
          const info = await stat(guardDir).catch(() => null)
          if (info && Date.now() - info.mtimeMs > GUARD_STALE_MS) {
            await rmdir(guardDir).catch(() => {})
          }
        }
        if (entries.length === 1) {
          const match = /^(\d+)-[0-9a-f-]{36}$/.exec(entries[0])
          const ownerPath = path.join(guardDir, entries[0])
          const ownerStat = match ? await stat(ownerPath).catch(() => null) : null
          const owner = await readFile(ownerPath, 'utf8')
            .then((content): { startedAt: number | null; processIdentity: string | null } => {
              try {
                const parsed = JSON.parse(content) as Record<string, unknown>
                return {
                  startedAt: typeof parsed?.startedAt === 'number' ? parsed.startedAt : null,
                  processIdentity:
                    typeof parsed?.processIdentity === 'string' ? parsed.processIdentity : null
                }
              } catch {
                return { startedAt: null, processIdentity: null }
              }
            })
            .catch(() => ({ startedAt: null, processIdentity: null }))
          if (
            match &&
            ownerStat &&
            Date.now() - ownerStat.mtimeMs > GUARD_STALE_MS &&
            !(await isProcessInstanceAlive(
              Number(match[1]),
              owner.startedAt,
              owner.processIdentity
            )) &&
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
        continue
      }
      let value: T | undefined
      let succeeded = false
      try {
        value = await fn()
        succeeded = true
      } catch {
        succeeded = false
      }
      const release = async (): Promise<boolean> => {
        try {
          const entries = await readdir(guardDir)
          if (!entries.includes(ownerName)) {
            return true
          }
          if (entries.length !== 1) {
            return false
          }
          await rename(guardDir, stagingDir)
          return true
        } catch (error) {
          return errorCode(error) === 'ENOENT'
        }
      }
      for (let attempt = 0; attempt < 3; attempt += 1) {
        if (await release()) {
          return succeeded
            ? { ok: true, value: value as T }
            : { ok: false, reason: 'operation-failed' }
        }
      }
      const cleanup = new Promise<void>((resolve) => {
        const retry = (): void => {
          const timer = setTimeout(() => {
            void release().then(async (released) => {
              if (released) {
                await rm(stagingDir, { recursive: true, force: true }).catch(() => {})
                resolve()
              } else {
                retry()
              }
            })
          }, 1_000)
          timer.unref?.()
        }
        retry()
      })
      return { ok: false, reason: 'release-failed', ...(succeeded ? { value } : {}), cleanup }
    }
    return { ok: false }
  } finally {
    await rm(stagingDir, { recursive: true, force: true }).catch(() => {})
  }
}
