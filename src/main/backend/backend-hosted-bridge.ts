import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { RpcDispatcher } from '../runtime/rpc/dispatcher'
import { runInRemoteCliBrowserScope } from '../runtime/desktop-browser-bridge/remote-cli-browser-scope'
import { isRuntimeOwnedSshTarget } from '../ssh/targets/ssh-target-runtime-ownership'
import type { RemoteRuntimeTransportSubscriptionCallbacks } from '#shared/remote-runtime/requests/remote-runtime-subscription-contract'
import type { BackendPortRpc } from '#shared/backend/backend-port-rpc'
import {
  HOSTED_BROWSER_EVENT,
  type HostedBridgeQuery,
  type HostedBridgeEvent
} from '#shared/backend/backend-hosted-browser'
import { getOrcadSshDeployment } from '#shared/remote-runtime/host-catalog/runtime-environments'
import { resolveEnvironment } from '#shared/remote-runtime/host-store/runtime-environment-store'
import {
  areActiveTeamCapabilitiesKnown,
  onTeamCapabilitiesInvalidated
} from '../orca-profiles/cloud-auth/active-team-capabilities'
import { isTeamBrowserUseBlocked } from '../browser/browser-team-policy'
import { getSshTargetRegistryStore } from '../ssh/targets/ssh-target-registry'
import { connectionManager, persistedStore } from '../ssh/application/ssh-application-context'
import {
  copyDesktopBrowserBridgeStops,
  desktopBrowserBridgeStops,
  setDesktopBrowserBridgeControl
} from '../runtime/desktop-browser-bridge/desktop-browser-bridge-reconcile'
import {
  attachDesktopBrowserBridge,
  isBridgeCandidate,
  listDesktopBrowserBridgeCandidates,
  supportsBridge
} from '../runtime/desktop-browser-bridge/desktop-browser-bridge-sockets'
import {
  clearDesktopBrowserBridgeUnroutedStatusCache,
  syncDesktopBrowserBridgeUnroutedStatuses
} from '../runtime/desktop-browser-bridge/desktop-browser-bridge-unrouted-sync'

export function createHostedBridge(root: string, control: BackendPortRpc) {
  let runtime: OrcaRuntimeService | undefined
  let dispatcher: RpcDispatcher | undefined
  let active = false
  const sockets = new Map<string, { targetId?: string; signal: AbortSignal; retire(): void }>()
  function eligible(environmentId: string, targetId: string) {
    return (
      active &&
      areActiveTeamCapabilitiesKnown() &&
      isBridgeCandidate(
        environmentId,
        getSshTargetRegistryStore()?.getTarget(targetId),
        connectionManager
      )
    )
  }
  function retireAll() {
    for (const socket of sockets.values()) {
      socket.retire()
    }
  }
  function notify(event: HostedBridgeEvent) {
    if (!active) {
      return
    }
    void control.call(HOSTED_BROWSER_EVENT, event).then((delivered) => {
      if (delivered !== true) {
        retireAll()
      }
    }, retireAll)
  }
  function sync(environmentId?: string) {
    if (!active) {
      return
    }
    for (const [id, socket] of sockets) {
      if (socket.targetId && !eligible(id, socket.targetId)) {
        socket.retire()
      }
    }
    syncDesktopBrowserBridgeUnroutedStatuses(connectionManager, environmentId)
  }
  function reconcile() {
    sync()
    notify({ op: 'bridgeReconcile' })
  }
  function install(service: OrcaRuntimeService) {
    runtime = service
    setDesktopBrowserBridgeControl({
      reconcile,
      resetEnvironment(environmentId) {
        sockets.get(environmentId)?.retire()
        sync(environmentId)
        notify({ op: 'bridgeReset', environmentId })
      },
      onSharedControlReady: sync,
      onAllowed(targetId) {
        notify({ op: 'bridgeAllowed', targetId, revision: desktopBrowserBridgeStops().revision })
      }
    })
    const offSettings = persistedStore?.onSettingsChanged?.((updates) => {
      if (
        'browserSshWorkspaceRoutingEnabled' in updates ||
        'browserSshWorkspaceRoutingDisabledTargetIds' in updates
      ) {
        reconcile()
      }
    })
    const rulesAllowBrowser = () => areActiveTeamCapabilitiesKnown() && !isTeamBrowserUseBlocked()
    let allowed = rulesAllowBrowser()
    const offRules = onTeamCapabilitiesInvalidated(() => {
      const next = rulesAllowBrowser()
      if (next !== allowed) {
        allowed = next
        reconcile()
      }
    })
    reconcile()
    return () => {
      active = false
      runtime = undefined
      dispatcher = undefined
      offSettings?.()
      offRules()
      setDesktopBrowserBridgeControl(null)
      retireAll()
      clearDesktopBrowserBridgeUnroutedStatusCache()
    }
  }
  async function candidate(environmentId: string) {
    if (!active || !runtime) {
      throw new Error('Browser bridge unavailable')
    }
    const environment = await resolveEnvironment(root, environmentId)
    const targetId = getOrcadSshDeployment(environment)?.sshTargetId
    if (!targetId || environment.id !== environmentId || !eligible(environmentId, targetId)) {
      throw new Error('Browser bridge host unavailable')
    }
    return targetId
  }
  async function dispatch(
    call: Extract<HostedBridgeQuery, { op: 'bridgeDispatch' }>,
    signal: AbortSignal
  ) {
    const { environmentId, targetId } = call.controller
    const socket = sockets.get(environmentId)
    const rpc =
      await import('../browser/desktop-browser-bridge/desktop-browser-bridge-rpc-dispatcher')
    if (!runtime || !socket || socket.targetId !== targetId || !eligible(environmentId, targetId)) {
      throw new Error('Browser bridge host unavailable')
    }
    const revoked = AbortSignal.any([signal, socket.signal])
    revoked.throwIfAborted()
    const current = (dispatcher ??= rpc.createDesktopBrowserBridgeRpcDispatcher(runtime))
    return runInRemoteCliBrowserScope(
      call.workspaceId,
      () => rpc.dispatchDesktopBrowserBridgeRpc(current, call.method, call.params),
      revoked,
      undefined,
      socket.signal,
      call.controller,
      call.commandId
    )
  }

  async function query(call: HostedBridgeQuery, signal: AbortSignal) {
    if (call.op === 'bridgeDispatch') {
      return dispatch(call, signal)
    }
    if (call.op === 'bridgePage') {
      if (!runtime) {
        throw new Error('Browser bridge unavailable')
      }
      const { tabs } = await runtime.browserTabList({})
      return (
        tabs.find((tab) => tab.browserPageId === call.page)?.browserPageId ??
        tabs.find((tab) => tab.unifiedTabId === call.page)?.browserPageId ??
        call.page
      )
    }
    if (call.op === 'bridgeNotice') {
      const noticed = persistedStore?.getSettings().desktopBrowserBridgeNoticedTargetIds ?? []
      if (!noticed.includes(call.targetId)) {
        persistedStore?.updateSettings({
          desktopBrowserBridgeNoticedTargetIds: [...noticed, call.targetId].slice(-200)
        })
      }
      return
    }
    if (call.op === 'bridgeDisallow') {
      const targets = getSshTargetRegistryStore()
      const target = targets?.getTarget(call.targetId)
      if (!targets || !target || isRuntimeOwnedSshTarget(target)) {
        return false
      }
      targets.updateTarget(call.targetId, { allowRemoteCliControl: false })
      return true
    }
    if (call.op === 'bridgeSupport') {
      await candidate(call.environmentId)
      return supportsBridge(root, call.environmentId)
    }
    active = true
    copyDesktopBrowserBridgeStops(call)
    if (!runtime) {
      return []
    }
    sync()
    if (!areActiveTeamCapabilitiesKnown()) {
      return []
    }
    const candidates = await listDesktopBrowserBridgeCandidates(root, connectionManager)
    return candidates.filter(({ environmentId, targetId }) => eligible(environmentId, targetId))
  }
  async function open(
    environmentId: string,
    callbacks: RemoteRuntimeTransportSubscriptionCallbacks,
    signal: AbortSignal,
    retire: () => void
  ) {
    if (sockets.has(environmentId)) {
      throw new Error('Browser bridge host unavailable')
    }
    // A reset must also cancel an open still reading the pairing.
    sockets.set(environmentId, { signal, retire })
    signal.addEventListener('abort', () => sockets.delete(environmentId), { once: true })
    const targetId = await candidate(environmentId)
    signal.throwIfAborted()
    sockets.set(environmentId, { targetId, signal, retire })
    return attachDesktopBrowserBridge(root, environmentId, callbacks, {
      signal,
      check(current) {
        if (current !== targetId || !eligible(environmentId, targetId)) {
          throw new Error('Browser bridge host unavailable')
        }
      }
    })
  }
  return { install, query, open }
}
