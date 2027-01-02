import { chmod, stat } from 'node:fs/promises'
import type * as pty from 'node-pty'
import { usesNodePtySpawnHelper } from '../node-pty-spawn-helper'
import { getNodePtySpawnHelperCandidates } from '../../providers/local-pty/local-pty-executable-spawn'
import { spawnWithSystemConptyFallback } from '../../windows/bundled-conpty-fallback'
import { RustPtyHostClient, type RustPtySpawnOptions } from './rust-pty-host-client'
import {
  ensureDetachedRustPtyHostServer,
  resolveDetachedRustPtyHostEndpoint,
  type DetachedRustPtyHostOptions,
  type RustPtyHostEndpoint
} from './rust-pty-host-endpoint'
import { errorMessage } from '#shared/errors/error-message'

let ensureSpawnHelperPromise: Promise<void> | null = null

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

declare const __ORCA_BUN_AOT__: boolean | undefined

export async function spawnNodePtyFallback(
  file: string,
  args: string[],
  options: RustPtySpawnOptions & { name?: string }
): Promise<pty.IPty> {
  if (typeof __ORCA_BUN_AOT__ === 'boolean' && __ORCA_BUN_AOT__) {
    throw new Error('node-pty fallback is unavailable in Bun AOT builds')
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

export async function connectCandidateRustPtyHost(params: {
  binaryPath: string
  detachedRuntimeDir: string | null
  wrapLaunch?: DetachedRustPtyHostOptions['wrapLaunch']
  retireOrphanedHost?: DetachedRustPtyHostOptions['retireOrphanedHost']
  skipPrivateFallback: boolean
  onClosed: (client: RustPtyHostClient) => void
}): Promise<RustPtyHostClient | null> {
  let client: RustPtyHostClient | null = null
  const handleClosed = () => {
    if (client) {
      params.onClosed(client)
    }
  }
  if (!params.detachedRuntimeDir) {
    client = new RustPtyHostClient(params.binaryPath, handleClosed)
    return client
  }
  const endpoint = resolveDetachedRustPtyHostEndpoint(params.detachedRuntimeDir)
  let launchedHostPid: number | null = null
  const connectDetached = async (): Promise<RustPtyHostClient> => {
    launchedHostPid = await ensureDetachedRustPtyHostServer(endpoint, params.binaryPath, {
      wrapLaunch: params.wrapLaunch
    })
    return RustPtyHostClient.connectDetached({
      endpoint,
      binaryPath: params.binaryPath,
      claimController: false,
      retainReplayBuffers: false,
      // Match HOST_READY_TIMEOUT_MS on cold start so Gatekeeper/Defender scans don't downgrade to a private host.
      timeoutMs: 8_000,
      onClosed: handleClosed
    })
  }
  try {
    const connected = await connectDetached()
    client = connected
    if (
      connected.hostPid !== null &&
      connected.hostPid !== launchedHostPid &&
      (await params.retireOrphanedHost?.(connected.hostPid, () => connected.shutdown()))
    ) {
      client = await connectDetached()
    }
    return client
  } catch (error) {
    if (params.skipPrivateFallback) {
      return null
    }
    if (!(error instanceof Error) || !error.message.includes('controller_already_connected')) {
      console.warn(
        '[rust-pty-host] Detached host unavailable; falling back to private Rust host:',
        errorMessage(error)
      )
    }
    client = new RustPtyHostClient(params.binaryPath, handleClosed)
    return client
  }
}

export function shouldRetryClaimHelloError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return false
  }
  if (
    error.message.startsWith('Timed out connecting to detached orca-terminal-host') ||
    error.message.includes('unauthorized') ||
    error.message.includes('host_shutting_down')
  ) {
    return false
  }
  const syscall = 'syscall' in error ? error.syscall : undefined
  const code = 'code' in error ? error.code : undefined
  return syscall !== 'connect' && syscall !== 'open' && code !== 'ENOENT' && code !== 'ECONNREFUSED'
}

export async function adoptDetachedRustPtyHost(params: {
  endpoint: RustPtyHostEndpoint
  binaryPath?: string
  handoverId?: string
  claimController: boolean
  startBuffered: boolean
  timeoutMs?: number
  onClosed: (client: RustPtyHostClient) => void
  notifyHostControllerChange: (pid: number | null) => Promise<void>
}): Promise<RustPtyHostClient> {
  const connect = async (): Promise<RustPtyHostClient> => {
    let client: RustPtyHostClient | null = null
    client = await RustPtyHostClient.connectDetached({
      endpoint: params.endpoint,
      binaryPath: params.binaryPath,
      claimController: params.claimController,
      handoverId: params.handoverId,
      startBuffered: params.startBuffered,
      timeoutMs: params.timeoutMs,
      retainReplayBuffers: false,
      onClosed: () => {
        if (client) {
          params.onClosed(client)
        }
      }
    })
    return client
  }
  const connectWithRetry = async (): Promise<RustPtyHostClient> => {
    try {
      return await connect()
    } catch (error) {
      if (!params.claimController || !shouldRetryClaimHelloError(error)) {
        throw error
      }
      // Claiming hello is idempotent on the host; retry once if the reply was lost after connect.
      return await connect()
    }
  }
  let client = await connectWithRetry()
  if (params.claimController) {
    // Post-claim: incumbent is already evicted, so controller-change notifications must roll forward.
    await params.notifyHostControllerChange(client.hostPid).catch((error) => {
      console.warn('[rust-pty-host] Failed to notify controller change after claim:', error)
    })
    if (client.isClosed) {
      client = await connectWithRetry()
      await params.notifyHostControllerChange(client.hostPid).catch(() => {})
    }
    return client
  }
  try {
    await params.notifyHostControllerChange(client.hostPid)
    if (client.isClosed) {
      throw new Error('Adopted detached Rust PTY host closed before controller setup completed')
    }
    return client
  } catch (error) {
    await client.detach().catch(() => {})
    await params.notifyHostControllerChange(null).catch(() => {})
    throw error
  }
}

export async function raceWithAbortSignal<T>(
  promise: Promise<T>,
  signal?: AbortSignal
): Promise<T> {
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
