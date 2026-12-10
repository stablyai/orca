import type * as pty from 'node-pty'
import { isBunStandaloneRuntime } from '../../../shared/runtime/bun-compiled-executable'
import { registerWslConsolePtyBackend } from '../../wsl/discovery/wsl-console-running-distros'
import { raceWithAbortSignal, spawnNodePtyFallback } from './node-pty-fallback'
import { isRustPtyHostEnabled, resolveRustPtyHostBinaryCandidates } from './rust-pty-binary-path'
import {
  ensureDetachedRustPtyHostServer,
  resolveDetachedRustPtyHostEndpoint,
  type DetachedRustPtyHostOptions,
  type RustPtyHostEndpoint
} from './rust-pty-host-endpoint'
import { RustPtyHostClient, type RustPtySpawnOptions } from './rust-pty-host-client'
import {
  getLastRustPtyHostLaunchStatus,
  isRustPtyHostStartupTimeoutError,
  recordRustPtyHostLaunchStatus,
  resetRustPtyHostLaunchStatus,
  setRustPtyHostLaunchObserver,
  type RustPtyHostLaunchReason,
  type RustPtyHostLaunchStatus
} from './rust-pty-launch-status'

export {
  getLastRustPtyHostLaunchStatus,
  setRustPtyHostLaunchObserver,
  type RustPtyHostLaunchReason,
  type RustPtyHostLaunchStatus
}

export type { DetachedRustPtyHostOptions }
export type UnifiedPtySpawnOptions = RustPtySpawnOptions & {
  name?: string
  preparedRustHost?: RustPtyHostClient | null
}

const FAILED_BINARY_CACHE_MS = 60_000

let sharedClient: RustPtyHostClient | null = null
let sharedClientInit: Promise<RustPtyHostClient | null> | null = null
let sharedClientInitSkippedPrivate = false
let detachedRuntimeDir: string | null = null
let detachedHostOptions: DetachedRustPtyHostOptions = {}
let reportedHostPid: number | null = null
let shutdownEpoch = 0
let failedBinaryUntil = 0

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
export const hasActiveRustPtyHostClient = (): boolean =>
  sharedClient !== null && !sharedClient.isClosed

export async function getSharedRustPtyHostClient(options?: {
  skipPrivateFallback?: boolean
}): Promise<RustPtyHostClient | null> {
  if (!isRustPtyHostEnabled()) {
    if (!options?.skipPrivateFallback) {
      recordRustPtyHostLaunchStatus('fallback_node', 'disabled_env')
    }
    return null
  }
  if (sharedClient && !sharedClient.isClosed) {
    return sharedClient
  }
  if (sharedClientInit) {
    const existing = await sharedClientInit
    if (existing && !existing.isClosed) {
      return existing
    }
    if (options?.skipPrivateFallback || !sharedClientInitSkippedPrivate) {
      return existing
    }
  }
  if (Date.now() < failedBinaryUntil) {
    if (!options?.skipPrivateFallback) {
      recordRustPtyHostLaunchStatus('fallback_node', 'disabled_after_failure')
    }
    return null
  }
  const epoch = shutdownEpoch
  sharedClientInitSkippedPrivate = false
  sharedClientInit = (async () => {
    const candidates = await resolveRustPtyHostBinaryCandidates()
    if (candidates.length === 0) {
      if (epoch === shutdownEpoch && !options?.skipPrivateFallback) {
        recordRustPtyHostLaunchStatus('fallback_node', 'binary_missing')
      }
      return null
    }
    let sawTimeout = false
    for (const binaryPath of candidates) {
      if (epoch !== shutdownEpoch) {
        return null
      }
      let client: RustPtyHostClient | null = null
      try {
        if (detachedRuntimeDir) {
          const endpoint = resolveDetachedRustPtyHostEndpoint(detachedRuntimeDir)
          await ensureDetachedRustPtyHostServer(endpoint, binaryPath, {
            wrapLaunch: detachedHostOptions.wrapLaunch
          })
          try {
            client = await RustPtyHostClient.connectDetached({
              endpoint,
              binaryPath,
              claimController: false,
              onClosed: () => clearSharedClient(client)
            })
          } catch (error) {
            if (
              !(error instanceof Error) ||
              !error.message.includes('controller_already_connected')
            ) {
              throw error
            }
            if (options?.skipPrivateFallback) {
              sharedClientInitSkippedPrivate = true
              return null
            }
            // Another daemon generation owns the detached host; use a private host so fresh terminals still work.
            client = new RustPtyHostClient(binaryPath, () => clearSharedClient(client))
          }
        } else {
          client = new RustPtyHostClient(binaryPath, () => clearSharedClient(client))
        }
        const ok = await client.ping(3_000)
        if (!ok || epoch !== shutdownEpoch) {
          if (!ok) {
            sawTimeout = true
          }
          await (client.isDetachedHost ? client.detach() : client.shutdown({ skipRpc: !ok }))
          if (epoch !== shutdownEpoch) {
            return null
          }
          continue
        }
        await notifyHostControllerChange(client.isDetachedHost ? client.hostPid : null, {
          commitOwner: client.isDetachedHost
        })
        if (client.isClosed || epoch !== shutdownEpoch) {
          await closeUnusedClient(client)
          await notifyHostControllerChange(null)
          return null
        }
        failedBinaryUntil = 0
        sharedClient = client
        recordRustPtyHostLaunchStatus('launched', 'ok', true)
        return client
      } catch (error) {
        if (isRustPtyHostStartupTimeoutError(error)) {
          sawTimeout = true
        }
        reportedHostPid = null
        if (client?.isDetachedHost) {
          await client.shutdownIfIdle().catch(() => {})
        }
        await closeUnusedClient(client)
      }
    }
    if (epoch === shutdownEpoch) {
      if (!isBunStandaloneRuntime()) {
        failedBinaryUntil = Date.now() + FAILED_BINARY_CACHE_MS
      }
      recordRustPtyHostLaunchStatus(
        'fallback_node',
        sawTimeout ? 'startup_timeout' : 'spawn_error',
        true
      )
    }
    return null
  })().finally(() => {
    sharedClientInit = null
  })
  return sharedClientInit
}

/** Pre-warm the detached Rust PTY host off the first-terminal path without starting a private fallback. */
export async function warmDetachedRustPtyHost(): Promise<void> {
  if (!detachedRuntimeDir || !isRustPtyHostEnabled() || sharedClient || sharedClientInit) {
    return
  }
  if (await isDetachedRustPtyHostOwnedByAnotherDaemon()) {
    return
  }
  await getSharedRustPtyHostClient({ skipPrivateFallback: true }).catch(() => null)
}

export async function adoptSharedRustPtyHostClient(
  endpoint: RustPtyHostEndpoint,
  options?: { claimController?: boolean; startBuffered?: boolean; binaryPath?: string }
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
  const client = await RustPtyHostClient.connectDetached({
    endpoint,
    binaryPath: options?.binaryPath,
    claimController: options?.claimController ?? true,
    startBuffered: options?.startBuffered ?? true,
    onClosed: () => {
      if (sharedClient === client) {
        sharedClient = null
        void Promise.resolve(notifyHostControllerChange(null)).catch(() => {})
      }
    }
  })
  sharedClient = client
  failedBinaryUntil = 0
  await notifyHostControllerChange(client.hostPid)
  return client
}

async function teardownSharedClient(close: (target: RustPtyHostClient) => Promise<void>) {
  const pending = sharedClientInit
  const client = sharedClient
  sharedClient = null
  try {
    if (client) {
      await close(client)
    }
    const started = pending ? await pending.catch(() => null) : null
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
  failedBinaryUntil = 0
  resetRustPtyHostLaunchStatus()
  await teardownSharedClient(async (target) => {
    if (target.isDetachedHost && !options?.forceKill) {
      if (!(await target.shutdownIfIdle()) && !target.isClosed) {
        await target.detach()
      }
      return
    }
    await target.shutdown()
  })
}

export async function prepareUnifiedPtyHost(
  signal?: AbortSignal
): Promise<RustPtyHostClient | null> {
  signal?.throwIfAborted()
  return raceWithAbortSignal(getSharedRustPtyHostClient(), signal)
}

/**
 * Spawns a PTY through the thin Rust `orca-terminal-host` bridge when available,
 * falling back to `node-pty` only when disabled via `ORCA_USE_RUST_PTY_HOST=0` or absent outside standalone Bun.
 */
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
    throw new Error('orca-terminal-host binary is missing or failed to start under standalone Bun')
  }
  return spawnNodePtyFallback(file, args, options)
}

registerWslConsolePtyBackend(spawnUnifiedPty)
