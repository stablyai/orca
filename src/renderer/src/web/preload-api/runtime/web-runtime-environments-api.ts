import { createWebRuntimeEnvironmentSubscriber } from './web-runtime-subscription'
import { pairedRuntimeConnectionFromOffer } from '../../../../../shared/remote-runtime/pairing/paired-runtime-connection'
import {
  createWebRuntimeSubscriptionApiControl,
  type WebRuntimeSubscriptionRegistration
} from './web-runtime-crew-subscription'
const pendingSubscriptions = new Map<string, WebRuntimeSubscriptionRegistration>()
import type { PreloadApi } from '../../../../../preload/api-types'
import { parseHostAccessLink } from '../../../../../shared/remote-runtime/pairing/remote-pairing-address'
import {
  cancelledPairingVerificationResult,
  verifyRemotePairingRuntimeStatus,
  type PairingVerificationCancelResult,
  type PairingVerificationStage,
  type VerifyAndAddRuntimeEnvironmentResult
} from '../../../../../shared/remote-runtime/pairing/remote-pairing-verification'
import type { RuntimeRpcResponse } from '../../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { RuntimeStatus } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { parseWebPairingInput } from '../../pairing/web-pairing'
import { notifyRateLimitsEnvironmentChanged } from '../agents/web-rate-limits-api'
import { WebRuntimeClient } from '../../runtime/client/web-runtime-client'
import { isWebRuntimeUnauthorizedError } from '../../runtime/client/web-runtime-client-error'
import {
  createStoredWebRuntimeEnvironment,
  redactStoredWebRuntimeEnvironment,
  saveStoredWebRuntimeEnvironment
} from '../../pairing/web-runtime-environment'
import { translate } from '@/i18n/i18n'
import { translateHostAccessLinkError } from '@/lib/remote-pairing/remote-pairing-copy'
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
type PendingWebVerification = {
  controller: AbortController
  cancelToken: string | undefined
  committed: boolean
}
const pendingVerifications = new Map<string, PendingWebVerification>()

async function verifyAndAddFromPairingCodeInWeb(
  args: { name: string; pairingCode: string; allowLoopback?: boolean },
  signal: AbortSignal,
  onStage?: (stage: PairingVerificationStage) => void,
  onCommitted?: () => void
): Promise<VerifyAndAddRuntimeEnvironmentResult> {
  if (signal.aborted) {
    return cancelledPairingVerificationResult()
  }
  const parsed = parseHostAccessLink(args.pairingCode)
  if (!parsed.ok) {
    return {
      ok: false,
      kind: 'access-link-invalid',
      message: translateHostAccessLinkError(parsed.kind)
    }
  }
  if (parsed.value.endpointKind === 'loopback' && !args.allowLoopback) {
    return {
      ok: false,
      kind: 'host-unreachable',
      message: translate(
        'auto.web.webPreloadApi.loopbackPairingBlocked',
        'This access link points back to this device.'
      )
    }
  }
  let client: WebRuntimeClient | null = null
  let runtimeStatus: RuntimeStatus
  onStage?.('verifying')
  try {
    client = new WebRuntimeClient(pairedRuntimeConnectionFromOffer(parsed.value.pairing))
    const response = (await client.call('status.get', undefined, {
      timeoutMs: 15_000,
      signal
    })) as RuntimeRpcResponse<RuntimeStatus>
    if (!response.ok) {
      return {
        ok: false,
        kind: 'connection-interrupted',
        message: response.error.message
      }
    }
    const statusVerification = verifyRemotePairingRuntimeStatus(response.result)
    if (!statusVerification.ok) {
      return statusVerification
    }
    runtimeStatus = statusVerification.runtimeStatus
  } catch (error) {
    if (signal.aborted || (error instanceof Error && error.name === 'AbortError')) {
      return cancelledPairingVerificationResult()
    }
    if (error instanceof Error && error.message.startsWith('Invalid public key')) {
      return {
        ok: false,
        kind: 'access-link-invalid',
        message: translate(
          'auto.web.webPreloadApi.remotePairingInvalidDetails',
          'This access link contains invalid connection details.'
        )
      }
    }
    if (
      isWebRuntimeUnauthorizedError(error) ||
      (error instanceof Error && error.message.startsWith('Unauthorized.'))
    ) {
      return {
        ok: false,
        kind: 'access-link-invalid',
        message: error.message
      }
    }
    return {
      ok: false,
      kind: 'host-unreachable',
      message: translate(
        'auto.web.webPreloadApi.remotePairingUnreachable',
        'Cannot reach Orca at {{endpoint}}.',
        { endpoint: parsed.value.displayEndpoint }
      )
    }
  } finally {
    client?.close()
  }
  if (signal.aborted) {
    return cancelledPairingVerificationResult()
  }
  onStage?.('saving')
  const usesSshTunnel = parsed.value.endpointKind === 'loopback' && args.allowLoopback === true
  const nextEnvironment = {
    ...createStoredWebRuntimeEnvironment({
      name: args.name,
      offer: parsed.value.pairing,
      previousEnvironment: webRuntimeState.activeEnvironment,
      ...(usesSshTunnel ? { connectionDependency: 'ssh-tunnel' as const } : {})
    }),
    ...(runtimeStatus.pairedDeviceId ? { pairedDeviceId: runtimeStatus.pairedDeviceId } : {})
  }
  if (signal.aborted) {
    return cancelledPairingVerificationResult()
  }
  onCommitted?.()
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
  notifyRateLimitsEnvironmentChanged(null)
  closeActiveRuntimeClients()
  webRuntimeState.activeEnvironment = nextEnvironment
  notifyRateLimitsEnvironmentChanged()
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
      notifyRateLimitsEnvironmentChanged(null)
      closeActiveRuntimeClients()
      webRuntimeState.activeEnvironment = createStoredWebRuntimeEnvironment({
        name,
        offer,
        previousEnvironment
      })
      notifyRateLimitsEnvironmentChanged()
      manuallyDisconnectedEnvironmentIds.clear()
      saveStoredWebRuntimeEnvironment(webRuntimeState.activeEnvironment)
      return { environment: redactStoredWebRuntimeEnvironment(webRuntimeState.activeEnvironment) }
    },
    verifyAndAddFromPairingCode: async (args, options) => {
      if (args.requestId && pendingVerifications.has(args.requestId)) {
        throw new Error('Pairing verification request id is already in use.')
      }
      const cancelToken =
        typeof args.cancelToken === 'string' && args.cancelToken.length > 0
          ? args.cancelToken
          : undefined
      const controller = new AbortController()
      const entry: PendingWebVerification = { controller, cancelToken, committed: false }
      if (args.requestId) {
        pendingVerifications.set(args.requestId, entry)
      }
      try {
        return await verifyAndAddFromPairingCodeInWeb(
          args,
          controller.signal,
          options?.onStage,
          () => {
            entry.committed = true
          }
        )
      } finally {
        if (args.requestId && pendingVerifications.get(args.requestId) === entry) {
          pendingVerifications.delete(args.requestId)
        }
      }
    },
    cancelVerifyAndAddFromPairingCode: async ({
      requestId,
      cancelToken
    }): Promise<PairingVerificationCancelResult> => {
      const entry = pendingVerifications.get(requestId)
      if (
        !entry ||
        typeof cancelToken !== 'string' ||
        cancelToken.length === 0 ||
        entry.cancelToken !== cancelToken
      ) {
        return 'not-found'
      }
      if (entry.committed) {
        return 'committed'
      }
      pendingVerifications.delete(requestId)
      entry.controller.abort()
      return 'cancelled'
    },
    // Why: the browser keeps a single paired server; pairing it again replaces that one.
    repairFromPairingCode: async () => ({
      ok: false,
      kind: 'environment-save-failed',
      message: translate(
        'auto.web.webPreloadApi.remotePairingRepairUnavailable',
        'Re-pairing is not available in the browser. Pair this browser with the server again.'
      )
    }),
    // Teammate views from a paired device are the desktop's only.
    bindTeammateView: async () => {},
    resolve: async ({ selector }) =>
      redactStoredWebRuntimeEnvironment(resolveEnvironment(selector)),
    remove: async ({ selector }) => {
      const environment = resolveEnvironment(selector)
      if (webRuntimeState.activeEnvironment?.id === environment.id) {
        removeActiveRuntimeEnvironment()
        notifyRateLimitsEnvironmentChanged()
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
