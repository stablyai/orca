import { chmod, stat } from 'node:fs/promises'
import type * as pty from 'node-pty'
import { isBunStandaloneRuntime } from '../../../shared/runtime/bun-compiled-executable'
import { usesNodePtySpawnHelper } from '../../orcad/native-runtime/node-pty-spawn-helper'
import { getNodePtySpawnHelperCandidates } from '../../providers/local-pty/local-pty-executable-spawn'
import { spawnWithSystemConptyFallback } from '../../windows/bundled-conpty-fallback'
import { registerWslConsolePtyBackend } from '../../wsl/discovery/wsl-console-running-distros'
import { resolveRustPtyHostBinaryCandidates } from './rust-pty-binary-path'
import { RustPtyHostClient, type RustPtySpawnOptions } from './rust-pty-host-client'

export type UnifiedPtySpawnOptions = RustPtySpawnOptions & {
  name?: string
}

let sharedClient: RustPtyHostClient | null = null
let sharedClientInit: Promise<RustPtyHostClient | null> | null = null
let shutdownEpoch = 0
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

export function hasActiveRustPtyHostClient(): boolean {
  return sharedClient !== null && !sharedClient.isClosed
}

export async function getSharedRustPtyHostClient(): Promise<RustPtyHostClient | null> {
  if (sharedClient && !sharedClient.isClosed) {
    return sharedClient
  }
  if (sharedClientInit) {
    return sharedClientInit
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
        client = new RustPtyHostClient(binaryPath, () => {
          if (sharedClient === client) {
            sharedClient = null
          }
        })
        const ok = await client.ping(3_000)
        if (!ok || epoch !== shutdownEpoch) {
          await client.shutdown()
          if (epoch !== shutdownEpoch) {
            return null
          }
          continue
        }
        sharedClient = client
        return client
      } catch {
        if (client) {
          await client.shutdown().catch(() => {})
        }
      }
    }
    return null
  })().finally(() => {
    sharedClientInit = null
  })
  return sharedClientInit
}

export async function shutdownSharedRustPtyHostClient(): Promise<void> {
  shutdownEpoch += 1
  const pending = sharedClientInit
  const client = sharedClient
  sharedClient = null
  if (client) {
    await client.shutdown()
  }
  if (pending) {
    const started = await pending.catch(() => null)
    if (started && !started.isClosed) {
      await started.shutdown()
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
 * Spawns a PTY through the thin Rust `orca-terminal-host` stdio bridge when available,
 * falling back to `node-pty` only when the Rust host is disabled or absent in non-Bun dev.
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
