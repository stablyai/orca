import { chmod, stat } from 'node:fs/promises'
import type * as pty from 'node-pty'
import { isBunStandaloneRuntime } from '../../../shared/runtime/bun-compiled-executable'
import { usesNodePtySpawnHelper } from '../../orcad/native-runtime/node-pty-spawn-helper'
import { getNodePtySpawnHelperCandidates } from '../../providers/local-pty/local-pty-executable-spawn'
import { spawnWithSystemConptyFallback } from '../../windows/bundled-conpty-fallback'
import { registerWslConsolePtyBackend } from '../../wsl/discovery/wsl-console-running-distros'
import { isRustPtyHostEnabled, resolveRustPtyHostBinaryCandidates } from './rust-pty-binary-path'
import {
  ensureDetachedRustPtyHostServer,
  resolveDetachedRustPtyHostEndpoint,
  type RustPtyHostEndpoint,
  type RustPtyHostLaunchWrapper
} from './rust-pty-host-endpoint'
import { RustPtyHostClient, type RustPtySpawnOptions } from './rust-pty-host-client'

export type UnifiedPtySpawnOptions = RustPtySpawnOptions & {
  name?: string
  /** Reuse a host client resolved during spawn preparation to avoid duplicate launch probes. */
  preparedRustHost?: RustPtyHostClient | null
}

export type DetachedRustPtyHostOptions = {
  wrapLaunch?: RustPtyHostLaunchWrapper
  onControllerChange?: (c: {
    hostPid: number | null
    commitOwner?: boolean
    cleanRelease?: boolean
  }) => unknown
  commitHostOwnership?: () => Promise<void>
  isOwnedByAnotherDaemon?: () => Promise<boolean>
}

const FAILED_BINARY_CACHE_MS = 60_000

let sharedClient: RustPtyHostClient | null = null
let sharedClientInit: Promise<RustPtyHostClient | null> | null = null
let detachedRuntimeDir: string | null = null
let detachedHostOptions: DetachedRustPtyHostOptions = {}
let reportedHostPid: number | null = null
let shutdownEpoch = 0
let failedBinaryUntil = 0
let ensureSpawnHelperPromise: Promise<void> | null = null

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

async function ensureNodePtySpawnHelperExecutableAsync(): Promise<void> {
  if (!usesNodePtySpawnHelper(process.platform)) {
    return
  }
  ensureSpawnHelperPromise ??= (async () => {
    try {
      for (const candidate of getNodePtySpawnHelperCandidates()) {
        try {
          const mode = (await stat(candidate)).mode
          if ((mode & 0o111) === 0) {
            await chmod(candidate, mode | 0o755)
          }
          return
        } catch {
          // Try next candidate.
        }
      }
    } catch {
      // Best-effort helper permission repair before node-pty fallback.
    }
  })()
  await ensureSpawnHelperPromise
}

export async function getSharedRustPtyHostClient(): Promise<RustPtyHostClient | null> {
  if (!isRustPtyHostEnabled()) {
    return null
  }
  if (sharedClient && !sharedClient.isClosed) {
    return sharedClient
  }
  if (sharedClientInit) {
    return sharedClientInit
  }
  if (Date.now() < failedBinaryUntil) {
    return null
  }
  const epoch = shutdownEpoch
  sharedClientInit = (async () => {
    const candidates = await resolveRustPtyHostBinaryCandidates()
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
            // Another daemon generation owns the detached host; use a private host so fresh terminals still work.
            client = new RustPtyHostClient(binaryPath, () => clearSharedClient(client))
          }
        } else {
          client = new RustPtyHostClient(binaryPath, () => clearSharedClient(client))
        }
        const ok = await client.ping(3_000)
        if (!ok || epoch !== shutdownEpoch) {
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
          await (client.isDetachedHost ? client.detach() : client.shutdown({ skipRpc: true }))
          return null
        }
        failedBinaryUntil = 0
        sharedClient = client
        return client
      } catch {
        reportedHostPid = null
        if (client) {
          if (client.isDetachedHost) {
            await client.shutdownIfIdle().catch(() => {})
          }
          await (
            client.isDetachedHost ? client.detach() : client.shutdown({ skipRpc: true })
          ).catch(() => {})
        }
      }
    }
    if (candidates.length > 0 && epoch === shutdownEpoch && !isBunStandaloneRuntime()) {
      failedBinaryUntil = Date.now() + FAILED_BINARY_CACHE_MS
    }
    return null
  })().finally(() => {
    sharedClientInit = null
  })
  return sharedClientInit
}

export async function adoptSharedRustPtyHostClient(
  endpoint: RustPtyHostEndpoint,
  options?: { claimController?: boolean; startBuffered?: boolean; binaryPath?: string }
): Promise<RustPtyHostClient> {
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

async function raceWithAbortSignal<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) {
    return promise
  }
  signal.throwIfAborted()
  let onAbort: (() => void) | undefined
  const abortPromise = new Promise<never>((_resolve, reject) => {
    onAbort = () => {
      reject(signal.reason ?? new DOMException('The operation was aborted.', 'AbortError'))
    }
    signal.addEventListener('abort', onAbort, { once: true })
  })
  try {
    return await Promise.race([promise, abortPromise])
  } finally {
    if (onAbort) {
      signal.removeEventListener('abort', onAbort)
    }
  }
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
  await ensureNodePtySpawnHelperExecutableAsync()
  const nodePty = await import('node-pty')
  return spawnWithSystemConptyFallback(
    (useConptyDll) =>
      nodePty.spawn(file, args, {
        name: options.name ?? options.env?.TERM ?? 'xterm-256color',
        cols: options.cols ?? 80,
        rows: options.rows ?? 24,
        ...(options.cwd ? { cwd: options.cwd } : {}),
        ...(options.env ? { env: options.env } : {}),
        ...(process.platform === 'win32' ? { useConptyDll } : {})
      }),
    file
  )
}

registerWslConsolePtyBackend(spawnUnifiedPty)
