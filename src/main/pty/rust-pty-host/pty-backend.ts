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

export type UnifiedPtySpawnOptions = RustPtySpawnOptions & {
  name?: string
}

const FAILED_BINARY_CACHE_MS = 60_000

let sharedClient: RustPtyHostClient | null = null
let sharedClientInit: Promise<RustPtyHostClient | null> | null = null
let detachedRuntimeDir: string | null = null
let shutdownEpoch = 0
let failedBinaryUntil = 0
let ensureSpawnHelperPromise: Promise<void> | null = null

export function configureDetachedRustPtyHost(runtimeDir: string | null): void {
  detachedRuntimeDir = runtimeDir
}

export function getActiveRustPtyHostClient(): RustPtyHostClient | null {
  return sharedClient && !sharedClient.isClosed ? sharedClient : null
}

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

export function hasActiveRustPtyHostClient(): boolean {
  return sharedClient !== null && !sharedClient.isClosed
}

export async function getSharedRustPtyHostClient(): Promise<RustPtyHostClient | null> {
  if (!isRustPtyHostEnabled()) {
    recordRustPtyHostLaunchStatus('fallback_node', 'disabled_env')
    return null
  }
  if (sharedClient && !sharedClient.isClosed) {
    return sharedClient
  }
  if (sharedClientInit) {
    return sharedClientInit
  }
  if (Date.now() < failedBinaryUntil) {
    recordRustPtyHostLaunchStatus('fallback_node', 'disabled_after_failure')
    return null
  }
  const epoch = shutdownEpoch
  sharedClientInit = (async () => {
    const candidates = await resolveRustPtyHostBinaryCandidates()
    if (candidates.length === 0) {
      if (epoch === shutdownEpoch) {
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
          await ensureDetachedRustPtyHostServer(endpoint, binaryPath)
          try {
            client = await RustPtyHostClient.connectDetached({
              endpoint,
              binaryPath,
              claimController: false,
              onClosed: () => {
                if (sharedClient === client) {
                  sharedClient = null
                }
              }
            })
          } catch (error) {
            if (
              !(error instanceof Error) ||
              !error.message.includes('controller_already_connected')
            ) {
              throw error
            }
            // Another daemon generation owns the detached host; use a private host so fresh terminals still work.
            client = new RustPtyHostClient(binaryPath, () => {
              if (sharedClient === client) {
                sharedClient = null
              }
            })
          }
        } else {
          client = new RustPtyHostClient(binaryPath, () => {
            if (sharedClient === client) {
              sharedClient = null
            }
          })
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
        failedBinaryUntil = 0
        sharedClient = client
        recordRustPtyHostLaunchStatus('launched', 'ok', true)
        return client
      } catch (error) {
        if (isRustPtyHostStartupTimeoutError(error)) {
          sawTimeout = true
        }
        if (client) {
          await (
            client.isDetachedHost ? client.detach() : client.shutdown({ skipRpc: true })
          ).catch(() => {})
        }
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
      }
    }
  })
  sharedClient = client
  failedBinaryUntil = 0
  return client
}

export async function detachSharedRustPtyHostClient(): Promise<void> {
  shutdownEpoch += 1
  const pending = sharedClientInit
  const client = sharedClient
  sharedClient = null
  if (client) {
    await (client.isDetachedHost ? client.detach() : client.shutdown())
  }
  if (pending) {
    const started = await pending.catch(() => null)
    if (started && !started.isClosed) {
      await (started.isDetachedHost ? started.detach() : started.shutdown())
    }
  }
}

export async function shutdownSharedRustPtyHostClient(options?: {
  forceKill?: boolean
}): Promise<void> {
  shutdownEpoch += 1
  failedBinaryUntil = 0
  resetRustPtyHostLaunchStatus()
  const pending = sharedClientInit
  const client = sharedClient
  sharedClient = null
  const closeClient = async (target: RustPtyHostClient): Promise<void> => {
    if (target.isDetachedHost && !options?.forceKill) {
      const retired = await target.shutdownIfIdle()
      if (!retired && !target.isClosed) {
        await target.detach()
      }
      return
    }
    await target.shutdown()
  }
  if (client) {
    await closeClient(client)
  }
  if (pending) {
    const started = await pending.catch(() => null)
    if (started && !started.isClosed) {
      await closeClient(started)
    }
  }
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
  const rustHost = await raceWithAbortSignal(getSharedRustPtyHostClient(), options.signal)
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
