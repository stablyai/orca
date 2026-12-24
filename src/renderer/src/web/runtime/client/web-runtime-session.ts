import type {
  RuntimeHostStatusSnapshot,
  RuntimeHostStatusResponse
} from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import type { ZcodePlanSite } from '../../../../../shared/agent-accounts/usage-credentials/zcode-plan-sites'
import type { WorktreeVisibilityDefaults } from '../../../../../shared/repository/repo-types'
import { RuntimeRpcCallQueuePool } from '../../../../../shared/remote-runtime/rpc/runtime-rpc-call-queue'
import type { RuntimeRpcResponse } from '../../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { Worktree } from '../../../../../shared/worktree/types'
import { WebRuntimeClient } from './web-runtime-client'
import {
  clearStoredWebRuntimeEnvironment,
  getPreferredWebRuntimeConnection,
  readStoredWebRuntimeEnvironment,
  replaceStoredTokenWithDeviceKey,
  updateStoredEnvironmentRuntimeId,
  type StoredWebRuntimeEnvironment
} from '../../pairing/web-runtime-environment'
import { webRuntimeCredentialFor } from './web-runtime-credentials'
import { registerActiveWebEnvironmentReader } from './web-active-environment-ref'

import { translate } from '@/i18n/i18n'

export const webRuntimeState: {
  activeEnvironment: StoredWebRuntimeEnvironment | null
  zcodePlanSiteRuntimeOwner: string | null
  zcodePlanSiteRuntimeValue: ZcodePlanSite | null
  worktreeVisibilityDefaultsRuntimeEnvironmentId: string | null
  worktreeVisibilityDefaultsRuntimeValue: WorktreeVisibilityDefaults | null
  worktreeCardDetailsRowRuntimeEnvironmentId: string | null
  worktreeCardV2RuntimeEnvironmentId: string | null
  activeClient: WebRuntimeClient | null
  activeClientEnvironmentId: string | null
  activeClientPairingRevision: number | null
  cachedDetectedWorktrees: { loadedAt: number; worktrees: Worktree[] } | null
} = {
  activeEnvironment: null,
  zcodePlanSiteRuntimeOwner: null,
  zcodePlanSiteRuntimeValue: null,
  worktreeVisibilityDefaultsRuntimeEnvironmentId: null,
  worktreeVisibilityDefaultsRuntimeValue: null,
  worktreeCardDetailsRowRuntimeEnvironmentId: null,
  worktreeCardV2RuntimeEnvironmentId: null,
  activeClient: null,
  activeClientEnvironmentId: null,
  activeClientPairingRevision: null,
  cachedDetectedWorktrees: null
}

const statusListeners = new Set<(snapshot: RuntimeHostStatusSnapshot) => void>()
export function subscribeWebRuntimeStatus(
  callback: (snapshot: RuntimeHostStatusSnapshot) => void
): () => void {
  statusListeners.add(callback)
  return () => {
    statusListeners.delete(callback)
  }
}
export function readWebRuntimeStatusSnapshots(): RuntimeHostStatusSnapshot[] {
  const snapshot = webRuntimeState.activeClient?.statusOwner?.read()
  return snapshot ? [snapshot] : []
}
export async function observeWebRuntimeStatus(
  selector: string,
  timeoutMs?: number,
  force?: true
): Promise<RuntimeHostStatusResponse> {
  const environment = resolveEnvironment(selector)
  if (manuallyDisconnectedEnvironmentIds.has(environment.id)) {
    return manuallyDisconnectedResponse(environment)
  }
  if (webRuntimeState.activeClient) {
    // Why: an observe must not be answered by a client built for a replaced pairing.
    const client = cachedClientFor(environment) ?? getClientForEnvironment(environment)
    const owner = client.statusOwner
    if (owner) {
      return owner.refresh({ timeoutMs, observeOnly: true, ...(force ? { force } : {}) })
    }
  }
  const transient = new WebRuntimeClient(getPreferredWebRuntimeConnection(environment), {
    reconnect: false,
    credential: credentialFor(environment)
  })
  try {
    return (await transient.call('status.get', undefined, {
      timeoutMs
    })) as RuntimeHostStatusResponse
  } finally {
    transient.close()
  }
}

export const manuallyDisconnectedEnvironmentIds = new Set<string>()

export const runtimeCallQueuePool = new RuntimeRpcCallQueuePool()

export function invalidateRuntimeWorktreeCaches(): void {
  webRuntimeState.cachedDetectedWorktrees = null
}

export function getClientForEnvironment(
  environment: StoredWebRuntimeEnvironment
): WebRuntimeClient {
  if (manuallyDisconnectedEnvironmentIds.has(environment.id)) {
    throw new Error('runtime_manually_disconnected')
  }
  // Why: a request captured before a re-pair must not reopen a client with the replaced token.
  if (!isActivePairing(environment)) {
    throw new Error(PAIRING_CHANGED_MESSAGE)
  }
  let client = cachedClientFor(environment)
  if (!client) {
    webRuntimeState.activeClient?.close()
    client = new WebRuntimeClient(getPreferredWebRuntimeConnection(environment), {
      credential: credentialFor(environment),
      allowKeyMigration: true,
      status: {
        environmentId: environment.id,
        pairingRevision: environment.pairingRevision ?? environment.createdAt,
        publish: (snapshot) => {
          for (const listener of statusListeners) {
            listener(snapshot)
          }
        },
        verified: (response) => updateEnvironmentFromResponse(environment, response)
      }
    })
    webRuntimeState.activeClient = client
    webRuntimeState.activeClientEnvironmentId = environment.id
    webRuntimeState.activeClientPairingRevision = pairingRevisionOf(environment)
  }
  return client
}

function credentialFor(environment: StoredWebRuntimeEnvironment) {
  return webRuntimeCredentialFor(environment, {
    forgetStoredToken: (deviceId) => {
      if (isActivePairing(environment) && webRuntimeState.activeEnvironment) {
        webRuntimeState.activeEnvironment = replaceStoredTokenWithDeviceKey(
          webRuntimeState.activeEnvironment,
          deviceId
        )
      }
    },
    // Why not close clients here: the transport is mid-verdict and moves itself to auth-failed.
    forgetPairing: () => {
      if (isActivePairing(environment)) {
        const stored = readStoredWebRuntimeEnvironment()
        // Why: a stale tab must not erase a pairing another tab saved since this one loaded.
        if (
          !stored ||
          (stored.id === environment.id &&
            pairingRevisionOf(stored) === pairingRevisionOf(environment))
        ) {
          clearStoredWebRuntimeEnvironment()
        }
        webRuntimeState.activeEnvironment = null
      }
    }
  })
}

export function closeActiveRuntimeClients(): void {
  webRuntimeState.activeClient?.close()
  webRuntimeState.activeClient = null
  webRuntimeState.activeClientEnvironmentId = null
  webRuntimeState.activeClientPairingRevision = null
  invalidateRuntimeWorktreeCaches()
}

export function disconnectActiveRuntimeEnvironment(): void {
  closeActiveRuntimeClients()
}

export function removeActiveRuntimeEnvironment(): void {
  disconnectActiveRuntimeEnvironment()
  clearStoredWebRuntimeEnvironment()
  webRuntimeState.activeEnvironment = null
}

export function manuallyDisconnectedResponse(
  environment: StoredWebRuntimeEnvironment
): RuntimeRpcResponse<never> {
  return {
    id: 'runtime.manualDisconnect',
    ok: false,
    error: {
      code: 'runtime_manually_disconnected',
      message: translate(
        'auto.web.webPreloadApi.runtimeEnvironmentManuallyDisconnected',
        'Runtime environment is manually disconnected.'
      )
    },
    _meta: { runtimeId: environment.runtimeId }
  }
}

export function resolveEnvironment(selector: string): StoredWebRuntimeEnvironment {
  const environment = requireActiveEnvironment()
  if (selector === environment.id || selector === environment.name || selector === 'active') {
    return environment
  }
  if (environment.compatibleEnvironmentIds?.includes(selector)) {
    return environment
  }
  throw new Error(`Unknown Orca runtime environment: ${selector}`)
}

export function requireActiveEnvironment(): StoredWebRuntimeEnvironment {
  webRuntimeState.activeEnvironment =
    webRuntimeState.activeEnvironment ?? readStoredWebRuntimeEnvironment()
  if (!webRuntimeState.activeEnvironment) {
    throw new Error(
      translate('web.runtime.pairServerFirst', 'Pair this web client with an Orca server first.')
    )
  }
  return webRuntimeState.activeEnvironment
}

export function requireActiveEnvironmentOrNull(): StoredWebRuntimeEnvironment | null {
  webRuntimeState.activeEnvironment =
    webRuntimeState.activeEnvironment ?? readStoredWebRuntimeEnvironment()
  return webRuntimeState.activeEnvironment
}

registerActiveWebEnvironmentReader((mode) =>
  mode === 'loaded' ? webRuntimeState.activeEnvironment : requireActiveEnvironmentOrNull()
)

const PAIRING_CHANGED_MESSAGE = 'The paired Orca server changed while the request was in progress.'

export function assertActiveEnvironment(environmentId: string): void {
  if (requireActiveEnvironment().id !== environmentId) {
    throw new Error(PAIRING_CHANGED_MESSAGE)
  }
}

function pairingRevisionOf(environment: StoredWebRuntimeEnvironment): number {
  return environment.pairingRevision ?? environment.createdAt
}

function cachedClientFor(environment: StoredWebRuntimeEnvironment): WebRuntimeClient | null {
  const client = webRuntimeState.activeClient
  return client !== null &&
    webRuntimeState.activeClientEnvironmentId === environment.id &&
    webRuntimeState.activeClientPairingRevision === pairingRevisionOf(environment)
    ? client
    : null
}

/** Re-pairing the same server keeps its id, so only the revision tells the pairings apart. */
function isActivePairing(environment: StoredWebRuntimeEnvironment): boolean {
  const active = webRuntimeState.activeEnvironment
  return (
    active?.id === environment.id && pairingRevisionOf(active) === pairingRevisionOf(environment)
  )
}

export function updateEnvironmentFromResponse(
  environment: StoredWebRuntimeEnvironment,
  response: RuntimeRpcResponse<unknown>
): void {
  const active = webRuntimeState.activeEnvironment
  if (!active || !isActivePairing(environment)) {
    return
  }
  const runtimeId = response.ok ? response._meta.runtimeId : (response._meta?.runtimeId ?? null)
  const pairedDeviceId =
    response.ok &&
    typeof response.result === 'object' &&
    response.result !== null &&
    typeof (response.result as { pairedDeviceId?: unknown }).pairedDeviceId === 'string'
      ? (response.result as { pairedDeviceId: string }).pairedDeviceId
      : undefined
  // Why the active record: the captured one may predate another reply's update of this pairing.
  webRuntimeState.activeEnvironment = updateStoredEnvironmentRuntimeId(
    active,
    runtimeId,
    pairedDeviceId
  )
}
