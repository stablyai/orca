import { connect } from 'node:net'
import { lstat } from 'node:fs/promises'
import {
  abortSignalReason,
  throwIfSignalAborted
} from '../../../../shared/concurrency/abort-signal-reason'

const ENDPOINT_PROBE_TIMEOUT_MS = 500

/** Connected proves a listener; missing/refused prove death; unknown must leave the endpoint alone. */
export type SocketProbeOutcome = 'connected' | 'missing' | 'refused' | 'unknown'

export type SocketProbeOptions = {
  timeoutMs?: number
  signal?: AbortSignal
}

/** Positive proof that nothing is serving the endpoint. A timed-out probe proves nothing. */
export function endpointIsProvenDead(outcome: SocketProbeOutcome): boolean {
  return outcome === 'refused' || outcome === 'missing'
}

function isMissingFileError(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT'
}

export async function probeSocketConnect(
  socketPath: string,
  options?: SocketProbeOptions
): Promise<SocketProbeOutcome> {
  const signal = options?.signal
  throwIfSignalAborted(signal)
  const capMs =
    options?.timeoutMs === undefined
      ? ENDPOINT_PROBE_TIMEOUT_MS
      : Math.min(ENDPOINT_PROBE_TIMEOUT_MS, options.timeoutMs)
  if (capMs <= 0) {
    return 'unknown'
  }
  const deadlineMs = Date.now() + capMs
  return await new Promise((resolve, reject) => {
    let sock: ReturnType<typeof connect> | undefined
    let occupiedUnixEntry = false
    let settled = false
    const cleanup = (): void => {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      sock?.off('connect', onConnect)
      sock?.off('error', onError)
    }
    const settle = (result: SocketProbeOutcome): void => {
      if (settled) {
        return
      }
      settled = true
      cleanup()
      resolve(Date.now() >= deadlineMs ? 'unknown' : result)
    }
    const onAbort = (): void => {
      if (settled) {
        return
      }
      settled = true
      cleanup()
      sock?.destroy()
      reject(abortSignalReason(signal!))
    }
    const onConnect = (): void => {
      settle('connected')
      sock?.destroy()
    }
    const onError = (error: NodeJS.ErrnoException): void => {
      settle(
        // Non-sockets report ENOTSOCK on macOS and ECONNREFUSED on Linux.
        error.code === 'ECONNREFUSED' || error.code === 'ENOTSOCK'
          ? 'refused'
          : error.code === 'ENOENT'
            ? // A dangling symlink occupies the name but cannot serve it.
              occupiedUnixEntry
              ? 'refused'
              : 'missing'
            : 'unknown'
      )
    }
    const timer = setTimeout(() => {
      settle('unknown')
      sock?.destroy()
    }, capMs)
    timer.unref?.()
    signal?.addEventListener('abort', onAbort, { once: true })
    const start = (): void => {
      if (settled || Date.now() >= deadlineMs) {
        settle('unknown')
        return
      }
      try {
        sock = connect({ path: socketPath })
        sock.on('connect', onConnect)
        sock.on('error', onError)
      } catch {
        settle('unknown')
      }
    }
    if (process.platform === 'win32') {
      start()
    } else {
      // lstat sees dangling symlinks that still occupy the endpoint name.
      void lstat(socketPath).then(
        () => {
          occupiedUnixEntry = true
          start()
        },
        (error: unknown) => settle(isMissingFileError(error) ? 'missing' : 'unknown')
      )
    }
  })
}
