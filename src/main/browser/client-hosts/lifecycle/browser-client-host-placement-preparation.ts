import type { BrowserClientHostLeaseAuthority } from '../../../../shared/browser/client-hosting/browser-client-host-protocol'
import type {
  BrowserClientHostPlacementPreference,
  BrowserPageCreationPlacement
} from '../../../../shared/browser/client-hosting/browser-client-host-placement'
import { expectsBrowserClientHosting } from '../../../../shared/browser/client-hosting/browser-client-hosting-eligibility'
import type { KnownRuntimeEnvironment } from '../../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { RuntimeRpcResponse } from '../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { RuntimeStatus } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'

const SERVER_PLACEMENT = Object.freeze({ kind: 'server' as const })

type BrowserClientHostPlacementPreparationOptions = {
  selector: string
  expectedPairingRevision?: number
  preference: BrowserClientHostPlacementPreference
  enabled: boolean
  resolveEnvironment: (
    selector: string
  ) => KnownRuntimeEnvironment | Promise<KnownRuntimeEnvironment>
  getStatus: (environmentId: string) => Promise<RuntimeRpcResponse<RuntimeStatus>>
  startHost: (options: {
    environment: KnownRuntimeEnvironment
    authorityRuntimeId: string
  }) => Promise<BrowserClientHostLeaseAuthority>
  closeHost: (environmentId: string, error?: Error) => Promise<boolean>
}

export async function prepareBrowserClientHostPlacement(
  options: BrowserClientHostPlacementPreparationOptions
): Promise<BrowserPageCreationPlacement> {
  // Avoid a status round trip for an explicit server request; the setting alone defers to the server's ability to stream.
  if (options.preference === 'server') {
    return SERVER_PLACEMENT
  }

  const initialEnvironment = await options.resolveEnvironment(options.selector)
  const pairingRevision = requireCurrentPairing(initialEnvironment, options.expectedPairingRevision)
  const response = await options.getStatus(initialEnvironment.id)
  if (!response.ok) {
    // Callers that can't use a server page throw from getStatus; tab creation reports link failures.
    return SERVER_PLACEMENT
  }
  const status = response.result
  if (status.runtimeId !== response._meta.runtimeId) {
    throw new Error('browser_client_host_runtime_identity_changed')
  }
  const environment = await options.resolveEnvironment(initialEnvironment.id)
  requireCurrentPairing(environment, pairingRevision)
  if (
    !expectsBrowserClientHosting({
      environmentId: initialEnvironment.id,
      enabled: options.enabled,
      preference: options.preference,
      deviceScope: status.deviceScope,
      capabilities: status.capabilities
    })
  ) {
    return SERVER_PLACEMENT
  }
  if (status.graphStatus !== 'ready') {
    throw new Error('browser_client_host_runtime_not_ready')
  }

  const authority = await options.startHost({
    environment,
    authorityRuntimeId: status.runtimeId
  })
  const currentEnvironment = await options.resolveEnvironment(initialEnvironment.id)
  try {
    requireCurrentPairing(currentEnvironment, pairingRevision)
    if (authority.authorityRuntimeId !== status.runtimeId) {
      throw new Error('browser_client_host_runtime_identity_changed')
    }
  } catch (error) {
    const reason = error instanceof Error ? error : new Error(String(error))
    await options.closeHost(initialEnvironment.id, reason).catch(() => false)
    throw reason
  }
  return Object.freeze({
    kind: 'client',
    browserHostClientId: authority.browserHostClientId
  })
}

function requireCurrentPairing(
  environment: KnownRuntimeEnvironment,
  expectedRevision: number | undefined
): number {
  const revision = environment.pairingRevision ?? environment.createdAt
  if (expectedRevision !== undefined && revision !== expectedRevision) {
    throw new Error('browser_client_host_pairing_changed')
  }
  return revision
}
