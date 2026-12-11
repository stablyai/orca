import { randomBytes } from 'node:crypto'
import { join } from 'node:path'
import { DaemonClient } from '../transport/client/daemon-client'
import type { CompleteHandoverRetirementResult } from '../protocol/daemon-handover-protocol'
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

export async function completeCrossProtocolRetirement(
  legacyClient: DaemonClient,
  legacy: { protocolVersion: number; socketPath: string; tokenPath: string },
  connectTimeoutMs: number
): Promise<CompleteHandoverRetirementResult | null> {
  const first = await legacyClient
    .request<CompleteHandoverRetirementResult>('completeHandoverRetirement', undefined, 5_000)
    .catch(() => null)
  if (first !== null) {
    return first
  }
  // Retry once on a fresh client so a dropped connection never leaves migrated terminals on a
  // still-running legacy daemon before its adapter is mounted for chats.
  const retryClient = new DaemonClient({
    socketPath: legacy.socketPath,
    tokenPath: legacy.tokenPath,
    protocolVersion: legacy.protocolVersion
  })
  try {
    await retryClient.ensureConnectedWithin(connectTimeoutMs)
    return await retryClient
      .request<CompleteHandoverRetirementResult>('completeHandoverRetirement', undefined, 5_000)
      .catch(() => null)
  } catch {
    return null
  } finally {
    retryClient.disconnect()
  }
}
