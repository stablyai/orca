import { randomBytes } from 'node:crypto'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { RustNativeDaemonLaunchDetail } from '../../../shared/telemetry/schemas/telemetry-daemon-runtime-event-schemas'
import { trackRustNativeDaemonLaunch } from '../../telemetry/rust-native-daemon-telemetry'
import { isUnknownRequestTypeError } from '../endpoint/identity/daemon-endpoint-errors'
import type { CanImportHandoverResult } from '../protocol/daemon-handover-protocol'
import type { DaemonClient } from '../transport/client/daemon-client'
import { resolveDaemonUnixSocketPath } from '../endpoint/publication/daemon-socket-endpoint-path'

const REBIND_TIMEOUT_MS = 8_000
const REBIND_RETRY_MS = 40

export function trackHandover(
  outcome: 'handover_succeeded' | 'fallback_node',
  detail?: RustNativeDaemonLaunchDetail
): void {
  trackRustNativeDaemonLaunch({
    daemon: 'terminal_host',
    outcome,
    reason: outcome === 'handover_succeeded' ? 'ok' : 'handover_failed',
    ...(detail ? { detail } : {})
  })
}

export function canHandOverWindowsSource(
  client: Pick<DaemonClient, 'getDaemonIdentity'>,
  platform: NodeJS.Platform = process.platform
): boolean {
  return platform !== 'win32' || client.getDaemonIdentity()?.windowsReleasableHostJob === true
}

export async function checkCanImportHandover(
  client: Pick<DaemonClient, 'request'>
): Promise<CanImportHandoverResult> {
  try {
    return await client.request<CanImportHandoverResult>('canImportHandover', undefined, 3_000)
  } catch (error) {
    if (isUnknownRequestTypeError(error)) {
      return { ok: true }
    }
    throw error
  }
}

export function removePathsBestEffort(paths: readonly string[]): Promise<void[]> {
  return Promise.all(paths.map((p) => rm(p, { force: true }).catch(() => {})))
}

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
  stagedClient: Pick<DaemonClient, 'request'>,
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

export async function recoverAmbiguousSameProtocolHandover(params: {
  incumbent: Pick<DaemonClient, 'request' | 'disconnect'>
  stagedClient: Pick<DaemonClient, 'request' | 'disconnect'>
  target: { socketPath: string; tokenPath: string; pidPath: string }
  cleanupStaging: () => Promise<unknown>
  onIncumbentRetiring: () => void
}): Promise<boolean> {
  const idleCheck = await params.stagedClient
    .request<{ retiring?: boolean }>('shutdownIfIdle', undefined, 2_000)
    .catch(() => null)
  if (idleCheck?.retiring === true) {
    return false
  }
  // Mark incumbent retired BEFORE retiring/rebinding so a rebind throw never shuts down the staged owner.
  params.onIncumbentRetiring()
  await params.incumbent.request('completeHandoverRetirement', undefined, 3_000).catch(() => {})
  params.incumbent.disconnect()
  await rebindCanonicalEndpoint(params.stagedClient, params.target)
  await params.cleanupStaging()
  params.stagedClient.disconnect()
  trackHandover('handover_succeeded')
  return true
}
