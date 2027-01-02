import { connect } from 'node:net'
import { lstat } from 'node:fs/promises'
import { isFileMissing } from '#shared/errors/errno-code'
import { daemonSocketConnectPath } from './daemon-socket-endpoint-path'

const ENDPOINT_PROBE_TIMEOUT_MS = 500

/** Connected proves a listener; missing/refused prove death; unknown must leave the endpoint alone. */
export type SocketProbeOutcome = 'connected' | 'missing' | 'refused' | 'unknown'

/** Positive proof that nothing is serving the endpoint. A timed-out probe proves nothing. */
export function endpointIsProvenDead(outcome: SocketProbeOutcome): boolean {
  return outcome === 'refused' || outcome === 'missing'
}

export async function probeSocketConnect(
  socketPath: string,
  /** Diagnostic only. Access denied is still an unknown liveness verdict. */
  onAccessDenied?: () => void
): Promise<SocketProbeOutcome> {
  let occupiedUnixEntry = false
  if (process.platform !== 'win32') {
    try {
      // lstat sees dangling symlinks that still occupy the endpoint name.
      await lstat(socketPath)
      occupiedUnixEntry = true
    } catch (error) {
      return isFileMissing(error) ? 'missing' : 'unknown'
    }
  }
  return await new Promise((resolve) => {
    const sock = connect({ path: daemonSocketConnectPath(socketPath) })
    let settled = false
    const cleanup = (): void => {
      clearTimeout(timer)
      sock.off('connect', onConnect)
      sock.off('error', onError)
    }
    const settle = (result: SocketProbeOutcome): void => {
      if (settled) {
        return
      }
      settled = true
      cleanup()
      resolve(result)
    }
    const onConnect = (): void => {
      settle('connected')
      sock.destroy()
    }
    const onError = (error: NodeJS.ErrnoException): void => {
      if (error.code === 'EACCES' || error.code === 'EPERM') {
        onAccessDenied?.()
      }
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
      sock.destroy()
    }, ENDPOINT_PROBE_TIMEOUT_MS)
    sock.on('connect', onConnect)
    sock.on('error', onError)
  })
}
