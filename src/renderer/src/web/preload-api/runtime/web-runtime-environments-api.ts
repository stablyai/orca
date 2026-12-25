import { createWebRuntimeEnvironmentSubscriber } from './web-runtime-subscription'
import {
  createWebRuntimeSubscriptionApiControl,
  type WebRuntimeSubscriptionRegistration
} from './web-runtime-crew-subscription'
const pendingSubscriptions = new Map<string, WebRuntimeSubscriptionRegistration>()
import type { PreloadApi } from '../../../../../preload/api-types'
import type { VerifyAndAddRuntimeEnvironmentResult } from '../../../../../shared/remote-runtime/pairing/remote-pairing-verification'
import type { RuntimeStatus } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { parseWebPairingInput } from '../../pairing/web-pairing'
import { verifyWebPairingCode } from './web-runtime-pairing-verification'
import {
  createStoredWebRuntimeEnvironment,
  redactStoredWebRuntimeEnvironment,
  saveStoredWebRuntimeEnvironment,
  type StoredWebRuntimeEnvironment
} from '../../pairing/web-runtime-environment'
import { translate } from '@/i18n/i18n'
import { translateRemotePairingFailureDescription } from '@/lib/remote-pairing/remote-pairing-copy'
import {
  callEnvironmentEnvelope,
  callWebRuntimeEnvironment,
  getWebRuntimeStatus
} from '../../runtime/client/web-runtime-calls'
import {
  closeActiveRuntimeClients,
  subscribeWebRuntimeStatus,
  readWebRuntimeStatusSnapshots,
  disconnectActiveRuntimeEnvironment,
  getClientForEnvironment,
  manuallyDisconnectedEnvironmentIds,
  removeActiveRuntimeEnvironment,
  requireActiveEnvironmentOrNull,
  resolveEnvironment,
  webRuntimeState
} from '../../runtime/client/web-runtime-session'
export function createRuntimeEnvironmentsApi(): PreloadApi['runtimeEnvironments'] {
  return {
    onStatusChanged: subscribeWebRuntimeStatus,
    getStatusSnapshots: async () => readWebRuntimeStatusSnapshots(),
    list: async () => {
      const environment = requireActiveEnvironmentOrNull()
      return environment ? [redactStoredWebRuntimeEnvironment(environment)] : []
    },
    addFromPairingCode: async ({ name, pairingCode }) => {
      const offer = parseWebPairingInput(pairingCode)
      if (!offer) {
        throw new Error('Invalid Orca pairing code.')
      }
      const previousEnvironment = webRuntimeState.activeEnvironment
      closeActiveRuntimeClients()
      webRuntimeState.activeEnvironment = createStoredWebRuntimeEnvironment({
        name,
        offer,
        previousEnvironment
      })
      manuallyDisconnectedEnvironmentIds.clear()
      saveStoredWebRuntimeEnvironment(webRuntimeState.activeEnvironment)
      return { environment: redactStoredWebRuntimeEnvironment(webRuntimeState.activeEnvironment) }
    },
    verifyAndAddFromPairingCode: async ({ name, pairingCode, allowLoopback }) => {
      const verified = await verifyWebPairingCode(pairingCode, allowLoopback)
      if (!verified.ok) {
        return verified
      }
      const usesSshTunnel = verified.link.endpointKind === 'loopback' && allowLoopback === true
      const nextEnvironment = createStoredWebRuntimeEnvironment({
        name,
        offer: verified.link.pairing,
        previousEnvironment: webRuntimeState.activeEnvironment,
        ...(usesSshTunnel ? { connectionDependency: 'ssh-tunnel' as const } : {})
      })
      return connectVerifiedPairing(nextEnvironment, verified.runtimeStatus)
    },
    repairFromPairingCode: async ({ selector, pairingCode }) => {
      const saved = resolveEnvironment(selector)
      // Why loopback is fine: the saved server may run on this computer or behind a tunnel.
      const verified = await verifyWebPairingCode(pairingCode, true)
      if (!verified.ok) {
        return verified
      }
      const { connectionDependency } = saved
      const repaired = createStoredWebRuntimeEnvironment({
        name: saved.name,
        offer: verified.link.pairing,
        previousEnvironment: saved,
        ...(connectionDependency && verified.link.endpointKind === 'loopback'
          ? { connectionDependency }
          : {})
      })
      // Only a link for the saved server keeps its id.
      if (repaired.id !== saved.id) {
        return {
          ok: false,
          kind: 'different-server',
          message: translateRemotePairingFailureDescription('different-server', null)
        }
      }
      return connectVerifiedPairing(repaired, verified.runtimeStatus)
    },
    // Teammate views from a paired device are the desktop's only.
    bindTeammateView: async () => {},
    resolve: async ({ selector }) =>
      redactStoredWebRuntimeEnvironment(resolveEnvironment(selector)),
    remove: async ({ selector }) => {
      const environment = resolveEnvironment(selector)
      if (webRuntimeState.activeEnvironment?.id === environment.id) {
        removeActiveRuntimeEnvironment()
      }
      manuallyDisconnectedEnvironmentIds.delete(environment.id)
      return { removed: redactStoredWebRuntimeEnvironment(environment) }
    },
    disconnect: async ({ selector }) => {
      const environment = resolveEnvironment(selector)
      if (webRuntimeState.activeEnvironment?.id === environment.id) {
        manuallyDisconnectedEnvironmentIds.add(environment.id)
        disconnectActiveRuntimeEnvironment()
      }
      return { disconnected: redactStoredWebRuntimeEnvironment(environment) }
    },
    connect: ({ selector, timeoutMs }) => {
      const environment = resolveEnvironment(selector)
      manuallyDisconnectedEnvironmentIds.delete(environment.id)
      closeActiveRuntimeClients()
      return callEnvironmentEnvelope<RuntimeStatus>(
        environment.id,
        'status.get',
        undefined,
        timeoutMs
      )
    },
    getStatus: getWebRuntimeStatus,
    prepareBrowserClientHostPlacement: async () => ({ kind: 'server' }),
    call: callWebRuntimeEnvironment,
    // Explicit undefined keeps the web fallback proxy from spoofing desktop-only sub-APIs.
    managedOrcad: undefined,
    portForwards: undefined,
    wslHosts: undefined,
    ...createWebRuntimeSubscriptionApiControl(pendingSubscriptions),
    subscribe: createWebRuntimeEnvironmentSubscriber(pendingSubscriptions)
  }
}

/** Saves a verified pairing and moves this page's connection to it. */
function connectVerifiedPairing(
  environment: StoredWebRuntimeEnvironment,
  runtimeStatus: RuntimeStatus
): VerifyAndAddRuntimeEnvironmentResult {
  const nextEnvironment = {
    ...environment,
    ...(runtimeStatus.pairedDeviceId ? { pairedDeviceId: runtimeStatus.pairedDeviceId } : {})
  }
  // Why: a browser storage failure must leave the currently active host usable.
  try {
    saveStoredWebRuntimeEnvironment(nextEnvironment)
  } catch {
    return {
      ok: false,
      kind: 'environment-save-failed',
      message: translate(
        'auto.web.webPreloadApi.remotePairingSaveFailed',
        'Orca verified the host but could not save it. Check browser storage and try again.'
      )
    }
  }
  manuallyDisconnectedEnvironmentIds.clear()
  closeActiveRuntimeClients()
  webRuntimeState.activeEnvironment = nextEnvironment
  getClientForEnvironment(nextEnvironment).statusOwner?.acceptVerified({
    id: 'status.get',
    ok: true,
    result: runtimeStatus,
    _meta: { runtimeId: runtimeStatus.runtimeId }
  })
  return {
    ok: true,
    environment: redactStoredWebRuntimeEnvironment(nextEnvironment),
    runtimeStatus
  }
}
