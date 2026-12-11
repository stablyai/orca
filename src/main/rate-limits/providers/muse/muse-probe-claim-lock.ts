import { randomUUID } from 'node:crypto'
import { link, mkdir, readFile, rename, stat, unlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import {
  currentProcessIdentity,
  currentProcessStartTime,
  errorCode,
  isProcessInstanceAlive,
  withMuseProbeAccountGuard
} from './muse-probe-account-guard'

export { withMuseProbeAccountGuard } from './muse-probe-account-guard'

export type MuseProbeClaimHandle = {
  acquired: true
  token: string
  isOwned: () => Promise<boolean>
  renew: (nextNowMs: number, nextTtlMs: number) => Promise<boolean>
  release: () => Promise<boolean>
}

export type MuseProbeClaimResult = MuseProbeClaimHandle | { acquired: false; retryAtMs?: number }

type ClaimPayload = {
  token: string
  pid: number
  processStartTimeMs: number | null
  processIdentity: string | null
  createdAtMs: number
  expiresAtMs: number
}

const INCOMPLETE_CLAIM_GRACE_MS = 5_000

function claimLockPath(stateDir: string, accountKey: string): string {
  return path.join(stateDir, `account-${accountKey}.lock`)
}

function parseClaimPayload(content: string): ClaimPayload | null {
  try {
    const parsed: unknown = JSON.parse(content)
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return null
    }
    const obj: Record<string, unknown> = Object.fromEntries(Object.entries(parsed))
    if (
      typeof obj.token !== 'string' ||
      obj.token.length === 0 ||
      typeof obj.pid !== 'number' ||
      !Number.isInteger(obj.pid) ||
      obj.pid <= 0 ||
      typeof obj.expiresAtMs !== 'number' ||
      !Number.isFinite(obj.expiresAtMs)
    ) {
      return null
    }
    const createdAtMs =
      typeof obj.createdAtMs === 'number' && Number.isFinite(obj.createdAtMs) ? obj.createdAtMs : 0
    return {
      token: obj.token,
      pid: obj.pid,
      processStartTimeMs:
        typeof obj.processStartTimeMs === 'number' && Number.isFinite(obj.processStartTimeMs)
          ? obj.processStartTimeMs
          : null,
      processIdentity: typeof obj.processIdentity === 'string' ? obj.processIdentity : null,
      createdAtMs,
      expiresAtMs: obj.expiresAtMs
    }
  } catch {
    return null
  }
}

async function publishStagingFile(
  stagingPath: string,
  lockPath: string,
  replaceExisting: boolean
): Promise<'linked' | 'renamed'> {
  if (replaceExisting) {
    await rename(stagingPath, lockPath)
    return 'renamed'
  }
  try {
    await link(stagingPath, lockPath)
    return 'linked'
  } catch (error) {
    const code = errorCode(error)
    if (code === 'ENOTSUP' || code === 'EPERM' || code === 'ENOSYS' || code === 'EXDEV') {
      await rename(stagingPath, lockPath)
      return 'renamed'
    }
    throw error
  }
}

async function readClaimFile(
  lockPath: string
): Promise<{ kind: 'ok'; content: string } | { kind: 'missing' } | { kind: 'error' }> {
  try {
    return { kind: 'ok', content: await readFile(lockPath, 'utf8') }
  } catch (error) {
    return errorCode(error) === 'ENOENT' ? { kind: 'missing' } : { kind: 'error' }
  }
}

async function releaseClaimFile(
  stateDir: string,
  accountKey: string,
  token: string
): Promise<boolean> {
  const lockPath = claimLockPath(stateDir, accountKey)
  const guarded = await withMuseProbeAccountGuard(stateDir, accountKey, async () => {
    const current = await readClaimFile(lockPath)
    if (current.kind === 'missing') {
      return true
    }
    if (current.kind === 'error') {
      return false
    }
    const owner = parseClaimPayload(current.content)
    if (!owner) {
      return false
    }
    if (owner.token !== token) {
      return true
    }
    return unlink(lockPath).then(
      () => true,
      () => false
    )
  })
  return guarded.ok && guarded.value
}

function retryOrphanedClaimRelease(stateDir: string, accountKey: string, token: string): void {
  void releaseClaimFile(stateDir, accountKey, token).then((released) => {
    if (!released) {
      const timer = setTimeout(() => retryOrphanedClaimRelease(stateDir, accountKey, token), 1_000)
      timer.unref?.()
    }
  })
}

/**
 * Atomically claims exclusive cross-process ownership of a Muse account probe.
 * Publishes complete claim metadata via staged link/rename and serializes stale-claim recovery,
 * renewal, and ownership-verified release under an atomic guard directory.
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

  const token = randomUUID()
  const stagingPath = path.join(stateDir, `.claim-${accountKey}-${token}.tmp`)
  const payload: ClaimPayload = {
    token,
    pid: process.pid,
    processStartTimeMs: await currentProcessStartTime(),
    processIdentity: await currentProcessIdentity(),
    createdAtMs: nowMs,
    expiresAtMs: nowMs + ttlMs
  }

  let stagingConsumed = false
  try {
    await writeFile(stagingPath, JSON.stringify(payload), { encoding: 'utf8', flag: 'wx' })
    const guarded = await withMuseProbeAccountGuard<
      { acquired: true } | { acquired: false; retryAtMs?: number }
    >(stateDir, accountKey, async () => {
      const existingRead = await readClaimFile(lockPath)
      if (existingRead.kind === 'error') {
        // Inconclusive read (e.g. EACCES/EIO): never delete or overwrite an unreadable claim.
        return { acquired: false }
      }
      if (existingRead.kind === 'missing') {
        try {
          const mode = await publishStagingFile(stagingPath, lockPath, false)
          stagingConsumed = mode === 'renamed'
          return { acquired: true }
        } catch {
          return { acquired: false }
        }
      }

      const existing = parseClaimPayload(existingRead.content)
      if (existing !== null) {
        if (existing.expiresAtMs > nowMs) {
          return { acquired: false, retryAtMs: existing.expiresAtMs }
        }
        // Expiry alone does not prove a crash; never steal a claim whose owner process is still alive.
        if (
          await isProcessInstanceAlive(
            existing.pid,
            existing.processStartTimeMs,
            existing.processIdentity
          )
        ) {
          return { acquired: false }
        }
        const mode = await publishStagingFile(stagingPath, lockPath, true)
        stagingConsumed = mode === 'renamed'
        return { acquired: true }
      }

      // Protect unreadable/corrupt files during a creation grace window before treating as abandoned.
      const lockStat = await stat(lockPath).catch((statErr) =>
        errorCode(statErr) === 'ENOENT' ? ('missing' as const) : null
      )
      if (lockStat === 'missing') {
        try {
          const mode = await publishStagingFile(stagingPath, lockPath, false)
          stagingConsumed = mode === 'renamed'
          return { acquired: true }
        } catch {
          return { acquired: false }
        }
      }
      if (lockStat === null || Date.now() - lockStat.mtimeMs < INCOMPLETE_CLAIM_GRACE_MS) {
        return { acquired: false }
      }
      const mode = await publishStagingFile(stagingPath, lockPath, true)
      stagingConsumed = mode === 'renamed'
      return { acquired: true }
    })

    if (!guarded.ok) {
      if (guarded.reason === 'release-failed' && guarded.value?.acquired) {
        void guarded.cleanup.then(() => retryOrphanedClaimRelease(stateDir, accountKey, token))
      }
      return { acquired: false }
    }
    if (!guarded.value.acquired) {
      return guarded.value
    }
  } catch {
    return { acquired: false }
  } finally {
    if (!stagingConsumed) {
      await unlink(stagingPath).catch(() => {})
    }
  }

  let released = false
  return {
    acquired: true,
    token,
    isOwned: async () => {
      if (released) {
        return false
      }
      const current = await readClaimFile(lockPath)
      if (current.kind !== 'ok') {
        return false
      }
      return parseClaimPayload(current.content)?.token === token
    },
    renew: async (nextNowMs: number, nextTtlMs: number) => {
      if (released) {
        return false
      }
      const renewPath = path.join(stateDir, `.claim-${accountKey}-${token}-${randomUUID()}.tmp`)
      let renewConsumed = false
      try {
        const updated: ClaimPayload = {
          token,
          pid: process.pid,
          processStartTimeMs: payload.processStartTimeMs,
          processIdentity: payload.processIdentity,
          createdAtMs: payload.createdAtMs,
          expiresAtMs: nextNowMs + nextTtlMs
        }
        await writeFile(renewPath, JSON.stringify(updated), { encoding: 'utf8', flag: 'wx' })
        const guarded = await withMuseProbeAccountGuard(stateDir, accountKey, async () => {
          const current = await readClaimFile(lockPath)
          if (current.kind !== 'ok' || parseClaimPayload(current.content)?.token !== token) {
            return false
          }
          await rename(renewPath, lockPath)
          renewConsumed = true
          return true
        })
        return guarded.ok && guarded.value
      } catch {
        return false
      } finally {
        if (!renewConsumed) {
          await unlink(renewPath).catch(() => {})
        }
      }
    },
    release: async () => {
      if (released) {
        return true
      }
      released = await releaseClaimFile(stateDir, accountKey, token)
      return released
    }
  }
}
