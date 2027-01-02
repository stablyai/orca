import { existsSync, readFileSync } from 'node:fs'
import { parseDaemonPidFile } from '../endpoint/identity/daemon-pid-file-parse'
import { readVerifiedDaemonPid } from '../endpoint/identity/daemon-pid-identity'
import { inspectMacProcessCodeIdentity } from '../executable-host/macos/daemon-mac-code-identity'
import { getDaemonPidPath } from '../launch/daemon-spawner'
import { PROTOCOL_VERSION } from '../protocol/daemon-protocol-version'

// Unknown attribution must not trigger daemon replacement.
export type MacDaemonTccAttributionHealth = 'intact' | 'severed' | 'unknown'

const RESOLVED_CACHE_TTL_MS = 30_000

type CacheEntry = {
  key: string
  pending: Promise<MacDaemonTccAttributionHealth>
  /** null while in flight; Infinity for permanent verdicts; epoch ms for TTL-bounded verdicts. */
  expiresAtMs: number | null
}

let cachedHealth: CacheEntry | null = null

function getCacheKey(
  runtimeDir: string,
  socketPath: string,
  tokenPath: string,
  protocolVersion: number
): string | null {
  try {
    const pidRecord = readFileSync(getDaemonPidPath(runtimeDir, protocolVersion), 'utf8')
    const parsedPid = parseDaemonPidFile(pidRecord)
    if (!parsedPid) {
      return null
    }
    const spawnerExists = parsedPid.spawnerExecPath ? existsSync(parsedPid.spawnerExecPath) : null
    return JSON.stringify([socketPath, tokenPath, protocolVersion, pidRecord, spawnerExists])
  } catch {
    return null
  }
}

/** Check the daemon's own live code image too: in-place updates recreate spawnerExecPath (#20007). */
export async function getMacDaemonTccAttributionHealth(
  runtimeDir: string,
  socketPath: string,
  tokenPath: string,
  protocolVersion = PROTOCOL_VERSION
): Promise<MacDaemonTccAttributionHealth> {
  if (process.platform !== 'darwin') {
    return 'unknown'
  }
  const cacheKey = getCacheKey(runtimeDir, socketPath, tokenPath, protocolVersion)
  if (
    cacheKey &&
    cachedHealth?.key === cacheKey &&
    (cachedHealth.expiresAtMs === null || Date.now() < cachedHealth.expiresAtMs)
  ) {
    return await cachedHealth.pending
  }

  let cacheTtlMs: number | null = null
  const pending = (async (): Promise<MacDaemonTccAttributionHealth> => {
    const parsedPid = await readVerifiedDaemonPid(
      runtimeDir,
      socketPath,
      tokenPath,
      protocolVersion
    )
    if (!parsedPid) {
      return 'unknown'
    }
    if (parsedPid.spawnerExecPath && !existsSync(parsedPid.spawnerExecPath)) {
      cacheTtlMs = Number.POSITIVE_INFINITY
      return 'severed'
    }
    const { identity } = await inspectMacProcessCodeIdentity(parsedPid.pid)
    if (identity === 'unresolvable') {
      // An unlinked executable cannot come back for the same PID record.
      cacheTtlMs = Number.POSITIVE_INFINITY
      return 'severed'
    }
    if (identity === 'probe-failed') {
      return 'unknown'
    }
    if (!parsedPid.spawnerExecPath) {
      return 'unknown'
    }
    // Keep parked bundles uncached after settling so mid-run deletion is caught immediately.
    if (identity === 'resolved') {
      cacheTtlMs = RESOLVED_CACHE_TTL_MS
    }
    return 'intact'
  })()

  const entry: CacheEntry = { key: cacheKey ?? '', pending, expiresAtMs: null }
  if (cacheKey) {
    cachedHealth = entry
  }
  let health: MacDaemonTccAttributionHealth
  try {
    health = await pending
  } catch (error) {
    if (cachedHealth === entry) {
      cachedHealth = null
    }
    throw error
  }
  if (cacheKey && cachedHealth === entry) {
    if (cacheTtlMs === null) {
      cachedHealth = null
    } else {
      entry.expiresAtMs =
        cacheTtlMs === Number.POSITIVE_INFINITY ? Number.POSITIVE_INFINITY : Date.now() + cacheTtlMs
    }
  }
  return health
}
