import { readFile } from 'node:fs/promises'
import { getDaemonPidPath } from './daemon-spawner'
import { readVerifiedDaemonPid } from '../endpoint/identity/daemon-pid-identity'
import { PROTOCOL_VERSION } from '../protocol/daemon-protocol-version'
import type { DaemonClient } from '../transport/client/daemon-client'
import type { ListSessionsResult, ShutdownIfIdleResult } from '../protocol/daemon-rpc-contract'
import { remainingDaemonRequestTimeoutMs } from './daemon-request-deadline'

const STALE_BUNDLE_PROBE_TIMEOUT_MS = 2_000
const STALE_BUNDLE_RECHECK_MS = 30_000

type StaleBundleInventory = {
  generation: number
  blocker: string | null | undefined
  liveRelays: number | undefined
  recheckAt: number
}

const staleBundleInventories = new WeakMap<DaemonClient, StaleBundleInventory>()

export function noteStaleBundleSessionExit(client: DaemonClient, sessionId: string): void {
  const inventory = staleBundleInventories.get(client)
  if (inventory && (inventory.blocker == null || inventory.blocker === sessionId)) {
    staleBundleInventories.delete(client)
  }
}

async function canCheckIdleRetirement(
  client: DaemonClient,
  generation: number,
  deadline: number
): Promise<boolean> {
  const cached = staleBundleInventories.get(client)
  if (cached?.generation === generation) {
    if (performance.now() < cached.recheckAt) {
      return false
    }
    if (cached.blocker === null) {
      cached.recheckAt = performance.now() + STALE_BUNDLE_RECHECK_MS
      return true
    }
    if (cached.blocker !== undefined) {
      // An unattached PTY can exit without notifying this client. Check only that witness.
      try {
        const { size } = await client.request<{ size: unknown }>(
          'getSize',
          { sessionId: cached.blocker },
          remainingDaemonRequestTimeoutMs(deadline)
        )
        if (size !== null) {
          return false
        }
      } catch (error) {
        cached.recheckAt = performance.now() + STALE_BUNDLE_RECHECK_MS
        throw error
      }
    }
  }

  const inventory: StaleBundleInventory = {
    generation,
    blocker: undefined,
    liveRelays: undefined,
    recheckAt: 0
  }
  staleBundleInventories.set(client, inventory)
  try {
    const { sessions, liveRelays } = await client.request<ListSessionsResult>(
      'listSessions',
      undefined,
      remainingDaemonRequestTimeoutMs(deadline)
    )
    const blocker = sessions.find((session) => session.isAlive)
    inventory.blocker = blocker?.sessionId ?? null
    inventory.liveRelays = liveRelays
    return !blocker && staleBundleInventories.get(client) === inventory
  } finally {
    // Only fresh spawn demand retries a missed event or a failed request.
    if (inventory.blocker == null) {
      inventory.recheckAt = performance.now() + STALE_BUNDLE_RECHECK_MS
    }
  }
}

let cachedDaemonBundleStaleness: {
  key: string
  pending: Promise<boolean | null>
} | null = null

export async function isDaemonStaleForCurrentBundle(
  runtimeDir: string,
  socketPath: string,
  tokenPath: string,
  currentAppVersion: string,
  protocolVersion = PROTOCOL_VERSION
): Promise<boolean> {
  let cacheKey: string | null = null
  try {
    cacheKey = JSON.stringify([
      runtimeDir,
      socketPath,
      tokenPath,
      currentAppVersion,
      protocolVersion,
      await readFile(getDaemonPidPath(runtimeDir, protocolVersion), 'utf8')
    ])
  } catch {
    // Retry the verified read below so a transient PID-file race does not become sticky.
  }

  if (cacheKey && cachedDaemonBundleStaleness?.key === cacheKey) {
    return (await cachedDaemonBundleStaleness.pending) ?? false
  }

  const pending = (async (): Promise<boolean | null> => {
    const parsedPid = await readVerifiedDaemonPid(
      runtimeDir,
      socketPath,
      tokenPath,
      protocolVersion
    )
    if (!parsedPid) {
      return null
    }

    if (parsedPid.appVersion !== null) {
      return parsedPid.appVersion !== currentAppVersion
    }

    // Replace legacy daemons without build metadata; archive mtimes cannot prove native-module freshness.
    return true
  })()
  if (cacheKey) {
    cachedDaemonBundleStaleness = { key: cacheKey, pending }
  }
  const stale = await pending
  if (
    stale === null &&
    cachedDaemonBundleStaleness?.key === cacheKey &&
    cachedDaemonBundleStaleness.pending === pending
  ) {
    cachedDaemonBundleStaleness = null
  }
  return stale ?? false
}

export async function requestStaleBundleRetirement(options: {
  client: DaemonClient
  runtimeDir: string
  socketPath: string
  tokenPath: string
  protocolVersion: number
  currentVersion: string
  ensureConnected: (deadlineMs: number) => Promise<void>
  hasLiveSessions: () => boolean
}): Promise<'preserved' | 'retiring' | 'unverifiable'> {
  const { client, runtimeDir, socketPath, tokenPath, protocolVersion, currentVersion } = options
  const deadline = Date.now() + STALE_BUNDLE_PROBE_TIMEOUT_MS
  try {
    await options.ensureConnected(deadline)
    const generation = client.getAuthenticatedConnectionGeneration()
    const appVersion = client.getDaemonIdentity()?.appVersion
    const stale =
      appVersion === undefined
        ? await isDaemonStaleForCurrentBundle(
            runtimeDir,
            socketPath,
            tokenPath,
            currentVersion,
            protocolVersion
          )
        : appVersion !== currentVersion
    if (
      !stale ||
      generation === null ||
      options.hasLiveSessions() ||
      !(await canCheckIdleRetirement(client, generation, deadline)) ||
      client.getAuthenticatedConnectionGeneration() !== generation ||
      options.hasLiveSessions()
    ) {
      return 'preserved'
    }
    const result = await client.request<ShutdownIfIdleResult>(
      'shutdownIfIdle',
      undefined,
      remainingDaemonRequestTimeoutMs(deadline)
    )
    const current = client.getAuthenticatedConnectionGeneration()
    const inventory = staleBundleInventories.get(client)
    if (
      result.retiring === false &&
      inventory?.generation === generation &&
      !inventory.liveRelays
    ) {
      // A refusal after an empty census may mean the host admitted work before the idle fence.
      inventory.blocker = undefined
    }
    return result.retiring && (current === generation || current === null)
      ? 'retiring'
      : 'preserved'
  } catch {
    // A timeout can be a lost refusal. Keep the authenticated transport and sibling attaches.
    if (client.isConnected() || options.hasLiveSessions()) {
      return 'preserved'
    }
    try {
      await options.ensureConnected(Date.now() + STALE_BUNDLE_PROBE_TIMEOUT_MS)
      return 'preserved'
    } catch {
      return 'unverifiable'
    }
  }
}
