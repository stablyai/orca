import { randomBytes } from 'node:crypto'
import { join } from 'node:path'
import type { DaemonClient } from '../transport/client/daemon-client'
import { resolveDaemonUnixSocketPath } from '../endpoint/publication/daemon-socket-endpoint-path'

const REBIND_TIMEOUT_MS = 8_000
const REBIND_RETRY_MS = 40

export function stagingEndpointsFor(runtimeDir: string, socketPath: string) {
  const shortId = randomBytes(4).toString('hex')
  return {
    stagingSocket:
      process.platform === 'win32'
        ? `${socketPath}-ho-${shortId}`
        : resolveDaemonUnixSocketPath(runtimeDir, `.ho-${shortId}.sock`),
    stagingTokenPath: join(runtimeDir, `.ho-${shortId}.tok`),
    stagingPidPath: join(runtimeDir, `.ho-${shortId}.pid`)
  }
}

export async function rebindCanonicalEndpoint(
  stagedClient: DaemonClient,
  target: { socketPath: string; tokenPath: string; pidPath: string }
): Promise<void> {
  const deadline = Date.now() + REBIND_TIMEOUT_MS
  let lastError: unknown = null
  while (Date.now() < deadline) {
    try {
      await stagedClient.request('rebindEndpoint', target, 3_000)
      return
    } catch (error) {
      lastError = error
      await new Promise((r) => setTimeout(r, REBIND_RETRY_MS))
    }
  }
  throw lastError instanceof Error
    ? lastError
    : new Error('Timed out rebinding canonical daemon socket after live handover')
}
