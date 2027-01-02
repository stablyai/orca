import type * as pty from 'node-pty'
import { isBunStandaloneRuntime } from '#shared/runtime/bun-compiled-executable'
import { registerWslConsolePtyBackend } from '../../wsl/discovery/wsl-console-running-distros'
import {
  adoptDetachedRustPtyHost,
  connectCandidateRustPtyHost,
  raceWithAbortSignal,
  spawnNodePtyFallback
} from './node-pty-fallback'
import {
  isRustPtyHostEnabled,
  resolveRustPtyHostBinaryCandidates,
  rustPtyHostCandidates
} from './rust-pty-binary-path'
import { copyRustPtyHostOffMount } from './rust-pty-host-off-mount'
import type { DetachedRustPtyHostOptions, RustPtyHostEndpoint } from './rust-pty-host-endpoint'
import type { RustPtyHostClient, RustPtySpawnOptions } from './rust-pty-host-client'
import * as launchStatus from './rust-pty-launch-status'
import type { RustNativeDaemonLaunchDetail } from '#shared/telemetry/schemas/telemetry-daemon-runtime-event-schemas'

export type { DetachedRustPtyHostOptions }
export type { RustPtyHostLaunchReason, RustPtyHostLaunchStatus } from './rust-pty-launch-status'
export {
  getLastRustPtyHostLaunchStatus,
  setRustPtyHostLaunchObserver
} from './rust-pty-launch-status'
export type UnifiedPtySpawnOptions = RustPtySpawnOptions & {
  name?: string
  preparedRustHost?: RustPtyHostClient | null
}

// Allow cold macOS Gatekeeper / Windows Defender scans on newly-updated binaries to complete before falling back.
const INITIAL_HOST_PING_TIMEOUT_MS = 10_000
const TAKE_BACK_TIMEOUT_MS = 2_000
const OWNER_RECHECK_MS = 1_000

let sharedClient: RustPtyHostClient | null = null
/** Its PTYs may still be taken back, so nothing else may open the host in between. */
let evictedClient: RustPtyHostClient | null = null
let sharedClientInit: Promise<{
  client: RustPtyHostClient | null
  skippedPrivate: boolean
}> | null = null
let sharedClientInitCanFallbackPrivate = false
let detachedRuntimeDir: string | null = null
let detachedHostOptions: DetachedRustPtyHostOptions = {}
let reportedHostPid: number | null = null
let shutdownEpoch = 0

function notifyHostControllerChange(
  hostPid: number | null,
  options?: { commitOwner?: boolean; cleanRelease?: boolean }
) {
  if (reportedHostPid === hostPid && !options?.commitOwner && !options?.cleanRelease) {
    return
  }
  reportedHostPid = hostPid
  return detachedHostOptions.onControllerChange?.({ hostPid, ...options })
}

const closeUnusedClient = (c: RustPtyHostClient | null) =>
  (c?.isDetachedHost ? c.detach() : c?.shutdown({ skipRpc: true }))?.catch(() => {})

function clearSharedClient(target: RustPtyHostClient | null): void {
  if (sharedClient === target) {
    evictedClient ??= target?.awaitsTakeBack ? target : null
    sharedClient = null
    void Promise.resolve(notifyHostControllerChange(null)).catch(() => {})
  }
}

export function configureDetachedRustPtyHost(
  runtimeDir: string | null,
  options?: DetachedRustPtyHostOptions
): void {
  detachedRuntimeDir = runtimeDir
  detachedHostOptions = options ?? {}
}

export const commitDetachedRustPtyHostOwnership = async (): Promise<void> =>
  detachedHostOptions.commitHostOwnership?.()
export const isDetachedRustPtyHostOwnedByAnotherDaemon = async (): Promise<boolean> =>
  (await detachedHostOptions.isOwnedByAnotherDaemon?.()) ?? false
export const getActiveRustPtyHostClient = (): RustPtyHostClient | null =>
  sharedClient && !sharedClient.isClosed ? sharedClient : null
export const hasActiveRustPtyHostClient = () => sharedClient !== null && !sharedClient.isClosed
export const hasPendingRustPtyHostInit = (): boolean =>
  sharedClientInit !== null && sharedClientInitCanFallbackPrivate

export async function getSharedRustPtyHostClient(options?: {
  skipPrivateFallback?: boolean
}): Promise<RustPtyHostClient | null> {
  if (!isRustPtyHostEnabled()) {
    if (!options?.skipPrivateFallback) {
      launchStatus.recordRustPtyHostLaunchStatus('fallback_node', 'disabled_env')
    }
    return null
  }
  if (sharedClient && !sharedClient.isClosed) {
    return sharedClient
  }
  if (evictedClient) {
    return null
  }
  if (sharedClientInit) {
    const existing = await sharedClientInit
    if (existing.client && !existing.client.isClosed) {
      return existing.client
    }
    if (options?.skipPrivateFallback || !existing.skippedPrivate) {
      return existing.client
    }
    // Re-enter so concurrent non-warm waiters share one private-host init instead of returning null.
    return getSharedRustPtyHostClient(options)
  }
  if (launchStatus.isRustPtyHostFailureCached()) {
    if (!options?.skipPrivateFallback) {
      launchStatus.recordRustPtyHostLaunchStatus('fallback_node', 'disabled_after_failure')
    }
    return null
  }
  const epoch = shutdownEpoch
  const noClient = (skippedPrivate = false) => ({ client: null, skippedPrivate })
  sharedClientInitCanFallbackPrivate = !options?.skipPrivateFallback
  sharedClientInit = (async () => {
    const candidates = await resolveRustPtyHostBinaryCandidates()
    if (candidates.length === 0 && detachedRuntimeDir) {
      const copy = await copyRustPtyHostOffMount(detachedRuntimeDir)
      candidates.push(...(copy ? [copy] : []))
    }
    if (candidates.length === 0) {
      if (epoch === shutdownEpoch && !options?.skipPrivateFallback) {
        launchStatus.recordRustPtyHostLaunchStatus('fallback_node', 'binary_missing')
      }
      return noClient(options?.skipPrivateFallback === true)
    }
    let timeoutDetail: RustNativeDaemonLaunchDetail | undefined
    let spawnDetail: RustNativeDaemonLaunchDetail | undefined
    for (const binaryPath of candidates) {
      if (epoch !== shutdownEpoch) {
        return noClient()
      }
      let client: RustPtyHostClient | null = null
      try {
        client = await connectCandidateRustPtyHost({
          binaryPath,
          detachedRuntimeDir,
          wrapLaunch: detachedHostOptions.wrapLaunch,
          retireOrphanedHost: detachedHostOptions.retireOrphanedHost,
          skipPrivateFallback: options?.skipPrivateFallback === true,
          onClosed: clearSharedClient
        })
        if (!client) {
          return noClient(true)
        }
        const ok = await client.ping(INITIAL_HOST_PING_TIMEOUT_MS)
        if (!ok || epoch !== shutdownEpoch) {
          if (!ok) {
            spawnDetail = 'ping_failed'
          }
          await (client.isDetachedHost ? client.detach() : client.shutdown({ skipRpc: !ok }))
          if (epoch !== shutdownEpoch) {
            return noClient()
          }
          continue
        }
        await notifyHostControllerChange(client.isDetachedHost ? client.hostPid : null, {
          commitOwner: client.isDetachedHost
        })
        if (client.isClosed || epoch !== shutdownEpoch) {
          await closeUnusedClient(client)
          await notifyHostControllerChange(null)
          return noClient()
        }
        launchStatus.resetRustPtyHostFailureCache()
        sharedClient = client
        launchStatus.recordRustPtyHostLaunchStatus('launched', 'ok', true)
        return { client, skippedPrivate: false }
      } catch (error) {
        const detail = launchStatus.classifyRustPtyHostLaunchError(error)
        if (launchStatus.isRustPtyHostStartupTimeoutError(error)) {
          timeoutDetail = detail
        } else {
          spawnDetail = detail
        }
        reportedHostPid = null
        if (client?.isDetachedHost) {
          await client.shutdownIfIdle().catch(() => {})
        }
        await closeUnusedClient(client)
      }
    }
    if (epoch === shutdownEpoch && !options?.skipPrivateFallback) {
      if (!isBunStandaloneRuntime()) {
        launchStatus.recordRustPtyHostFailureBackoff(Boolean(timeoutDetail))
      }
      const reason = timeoutDetail ? 'startup_timeout' : 'spawn_error'
      launchStatus.recordRustPtyHostLaunchStatus(
        'fallback_node',
        reason,
        true,
        timeoutDetail ?? spawnDetail
      )
    }
    return noClient(options?.skipPrivateFallback === true)
  })().finally(() => {
    sharedClientInit = null
    sharedClientInitCanFallbackPrivate = false
  })
  return (await sharedClientInit).client
}

/** Pre-warm the detached Rust PTY host off the first-terminal path without starting a private fallback. */
export async function warmDetachedRustPtyHost(): Promise<void> {
  if (
    !detachedRuntimeDir ||
    !isRustPtyHostEnabled() ||
    sharedClient ||
    sharedClientInit ||
    (await isDetachedRustPtyHostOwnedByAnotherDaemon())
  ) {
    return
  }
  await getSharedRustPtyHostClient({ skipPrivateFallback: true }).catch(() => null)
}

export async function adoptSharedRustPtyHostClient(
  endpoint: RustPtyHostEndpoint,
  options?: {
    handoverId?: string
    claimController?: boolean
    startBuffered?: boolean
    binaryPath?: string
  }
): Promise<RustPtyHostClient> {
  if (sharedClientInit) {
    await sharedClientInit.catch(() => null)
  }
  if (sharedClient && !sharedClient.isClosed) {
    if (!sharedClient.isDetachedHost) {
      throw new Error('Cannot adopt detached Rust PTY host while a private host is active')
    }
    await sharedClient.detach()
  }
  const client = await adoptDetachedRustPtyHost({
    endpoint,
    binaryPath: options?.binaryPath,
    claimController: options?.claimController ?? true,
    handoverId: options?.handoverId,
    startBuffered: options?.startBuffered ?? true,
    onClosed: clearSharedClient,
    notifyHostControllerChange: async (pid) => {
      await notifyHostControllerChange(pid)
    }
  })
  sharedClient = client
  launchStatus.resetRustPtyHostFailureCache()
  return client
}

/**
 * Asks for the terminals back after a successor's claim evicted `evicted`. Never forced: the host
 * refuses while any other controller is connected, and an accepted request ends the claim window.
 */
export async function takeBackSharedRustPtyHostClient(evicted: RustPtyHostClient): Promise<void> {
  if (!evicted.endpoint || sharedClientInit || (sharedClient && !sharedClient.isClosed)) {
    throw new Error('Another terminal host connection is in use')
  }
  const client = await adoptDetachedRustPtyHost({
    endpoint: evicted.endpoint,
    claimController: false,
    startBuffered: true,
    timeoutMs: TAKE_BACK_TIMEOUT_MS,
    onClosed: clearSharedClient,
    notifyHostControllerChange: async (pid) => {
      await notifyHostControllerChange(pid)
    }
  })
  sharedClient = client
  await client.takeBackPtys(evicted)
  evictedClient = null
  const commit = (): Promise<void> =>
    commitDetachedRustPtyHostOwnership().catch((error) => {
      console.warn('[rust-pty-host] Failed to record ownership after a takeback:', error)
    })
  await commit()
  // A successor that lost the host while writing its own record can land after ours.
  setTimeout(() => void (sharedClient === client && commit()), OWNER_RECHECK_MS).unref()
}

async function teardownSharedClient(close: (target: RustPtyHostClient) => Promise<void>) {
  const [pending, client] = [sharedClientInit, sharedClient]
  sharedClient = null
  evictedClient = null
  try {
    if (client) {
      await close(client)
    }
    const started = pending ? ((await pending.catch(() => null))?.client ?? null) : null
    if (started && !started.isClosed) {
      await close(started)
    }
  } finally {
    await notifyHostControllerChange(null, { cleanRelease: true })
  }
}

export async function detachSharedRustPtyHostClient(): Promise<void> {
  shutdownEpoch += 1
  await teardownSharedClient((t) => (t.isDetachedHost ? t.detach() : t.shutdown()))
}

export async function shutdownSharedRustPtyHostClient(options?: {
  forceKill?: boolean
}): Promise<void> {
  shutdownEpoch += 1
  launchStatus.resetRustPtyHostFailureCache()
  launchStatus.resetRustPtyHostLaunchStatus()
  await teardownSharedClient(async (target) => {
    if (!target.isDetachedHost || options?.forceKill) {
      await target.shutdown()
      return
    }
    if (!(await target.shutdownIfIdle()) && !target.isClosed) {
      await target.detach()
    }
  })
}

export async function prepareUnifiedPtyHost(signal?: AbortSignal) {
  signal?.throwIfAborted()
  return raceWithAbortSignal(getSharedRustPtyHostClient(), signal)
}

export async function spawnUnifiedPty(
  file: string,
  args: string[],
  options: UnifiedPtySpawnOptions = {}
): Promise<pty.IPty> {
  options.signal?.throwIfAborted()
  const rustHost =
    'preparedRustHost' in options
      ? options.preparedRustHost
      : await raceWithAbortSignal(getSharedRustPtyHostClient(), options.signal)
  options.signal?.throwIfAborted()
  if (rustHost) {
    return rustHost.spawnPty(file, args, options)
  }
  if (isBunStandaloneRuntime()) {
    const status = launchStatus.getLastRustPtyHostLaunchStatus()
    const detail = status
      ? `reason=${status.reason}${status.detail ? `, detail=${status.detail}` : ''}`
      : 'reason=unknown'
    const candidates = rustPtyHostCandidates().slice(0, 6).join(', ')
    const message = `orca-terminal-host binary is missing or failed to start under standalone Bun (${detail}; candidates=[${candidates}])`
    console.error(`[pty-backend] ${message}`)
    throw new Error(message)
  }
  return spawnNodePtyFallback(file, args, options)
}

registerWslConsolePtyBackend(spawnUnifiedPty)
