import { chmod, stat } from 'node:fs/promises'
import type * as pty from 'node-pty'
import {
  endpointIsProvenDead,
  probeSocketConnect
} from '../../daemon/endpoint/publication/daemon-endpoint-probe'
import { usesNodePtySpawnHelper } from '../../orcad/native-runtime/node-pty-spawn-helper'
import { getNodePtySpawnHelperCandidates } from '../../providers/local-pty/local-pty-executable-spawn'
import { spawnWithSystemConptyFallback } from '../../windows/bundled-conpty-fallback'
import { RustPtyHostClient, type RustPtySpawnOptions } from './rust-pty-host-client'
import {
  ensureDetachedRustPtyHostServer,
  resolveDetachedRustPtyHostEndpoint,
  type DetachedRustPtyHostOptions,
  type RustPtyHostEndpoint
} from './rust-pty-host-endpoint'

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

export async function spawnNodePtyFallback(
  file: string,
  args: string[],
  options: RustPtySpawnOptions & { name?: string }
): Promise<pty.IPty> {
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
  claimExistingHost?: DetachedRustPtyHostOptions['claimExistingHost']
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
  const scoped = process.platform === 'linux' && params.wrapLaunch !== undefined
  try {
    for (let attempt = 0; attempt < 2; attempt++) {
      const launchedPid = await ensureDetachedRustPtyHostServer(endpoint, params.binaryPath, {
        wrapLaunch: params.wrapLaunch
      })
      const existing = scoped && launchedPid === null
      const closed = existing ? Promise.withResolvers<void>() : null
      try {
        client = await RustPtyHostClient.connectDetached({
          endpoint,
          binaryPath: params.binaryPath,
          claimController: false,
          onClosed: () => {
            closed?.resolve()
            handleClosed()
          }
        })
      } catch (error) {
        if (
          existing &&
          attempt === 0 &&
          endpointIsProvenDead(await probeSocketConnect(endpoint.socketPath))
        ) {
          continue
        }
        throw error
      }
      // systemd-run --scope execs in place, but a concurrent host may have won the socket.
      if (scoped && launchedPid !== null && client.hostPid !== launchedPid) {
        await client.detach()
        break
      }
      if (closed && params.claimExistingHost) {
        if (client.hostPid === null) {
          throw new Error('Missing PID for existing detached terminal host')
        }
        const claimed = await params.claimExistingHost(client.hostPid, closed.promise)
        if (!claimed || client.isClosed) {
          continue
        }
      }
      return client
    }
  } catch (error) {
    await client?.detach().catch(() => {})
    if (
      !params.skipPrivateFallback &&
      (!(error instanceof Error) || !error.message.includes('controller_already_connected'))
    ) {
      console.warn(
        '[rust-pty-host] Detached host unavailable; falling back to private Rust host:',
        error instanceof Error ? error.message : String(error)
      )
    }
  }
  if (params.skipPrivateFallback) {
    return null
  }
  client = new RustPtyHostClient(params.binaryPath, handleClosed)
  return client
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
  claimController: boolean
  startBuffered: boolean
  onClosed: (client: RustPtyHostClient) => void
  notifyHostControllerChange: (pid: number | null) => Promise<void>
}): Promise<RustPtyHostClient> {
  const connect = async (): Promise<RustPtyHostClient> => {
    let client: RustPtyHostClient | null = null
    client = await RustPtyHostClient.connectDetached({
      endpoint: params.endpoint,
      binaryPath: params.binaryPath,
      claimController: params.claimController,
      startBuffered: params.startBuffered,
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
