import { chmod, stat } from 'node:fs/promises'
import type * as pty from 'node-pty'
import { usesNodePtySpawnHelper } from '../../orcad/native-runtime/node-pty-spawn-helper'
import { getNodePtySpawnHelperCandidates } from '../../providers/local-pty/local-pty-executable-spawn'
import { spawnWithSystemConptyFallback } from '../../windows/bundled-conpty-fallback'
import { RustPtyHostClient, type RustPtySpawnOptions } from './rust-pty-host-client'
import {
  ensureDetachedRustPtyHostServer,
  resolveDetachedRustPtyHostEndpoint,
  type DetachedRustPtyHostOptions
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
  try {
    await ensureDetachedRustPtyHostServer(endpoint, params.binaryPath, {
      wrapLaunch: params.wrapLaunch
    })
    client = await RustPtyHostClient.connectDetached({
      endpoint,
      binaryPath: params.binaryPath,
      claimController: false,
      onClosed: handleClosed
    })
    return client
  } catch (error) {
    if (params.skipPrivateFallback) {
      return null
    }
    if (!(error instanceof Error) || !error.message.includes('controller_already_connected')) {
      console.warn(
        '[rust-pty-host] Detached host unavailable; falling back to private Rust host:',
        error instanceof Error ? error.message : String(error)
      )
    }
    client = new RustPtyHostClient(params.binaryPath, handleClosed)
    return client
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
