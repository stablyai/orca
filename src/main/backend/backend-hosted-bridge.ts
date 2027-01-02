import {
  HOSTED_BROWSER_EVENT,
  type HostedBridgeEvent,
  type HostedBridgeQuery
} from '#shared/backend/backend-hosted-browser'
import type { BackendPortRpc } from '#shared/backend/backend-port-rpc'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import { getOrcadSshDeployment } from '#shared/remote-runtime/host-catalog/runtime-environments'
import { resolveEnvironment } from '#shared/remote-runtime/host-store/runtime-environment-store'
import { RemoteRuntimeClientError } from '#shared/remote-runtime/remote-runtime-client-error'
import type { RemoteRuntimeTransportSubscriptionCallbacks } from '#shared/remote-runtime/requests/remote-runtime-subscription-contract'
import { isTeamBrowserUseBlocked } from '../browser/browser-team-policy'
import {
  areActiveTeamCapabilitiesKnown,
  onTeamCapabilitiesInvalidated
} from '../orca-profiles/cloud-auth/active-team-capabilities'
import { setDesktopBrowserBridgeControl } from '../runtime/desktop-browser-bridge/desktop-browser-bridge-reconcile'
import {
  attachDesktopBrowserBridge,
  isDesktopBrowserBridgeCandidate,
  listDesktopBrowserBridgeCandidates,
  supportsDesktopBrowserBridge
} from '../runtime/desktop-browser-bridge/desktop-browser-bridge-sockets'
import {
  clearDesktopBrowserBridgeUnroutedStatusCache,
  syncDesktopBrowserBridgeUnroutedStatuses
} from '../runtime/desktop-browser-bridge/desktop-browser-bridge-unrouted-sync'
import { connectionManager, persistedStore } from '../ssh/application/ssh-application-context'
import { getSshTargetRegistryStore } from '../ssh/targets/ssh-target-registry'

const BRIDGE_NOTIFY_TIMEOUT_MS = 15_000
const BRIDGE_QUERY_TIMEOUT_MS = 20_000
const BRIDGE_OPEN_PREPARE_TIMEOUT_MS = 30_000
const MIN_RETRY_MS = 2_000
const MAX_RETRY_MS = 60_000

const unavailable = (message: string) =>
  new RemoteRuntimeClientError('remote_runtime_unavailable', message)

const reconcileRetryDelayMs = (failures: number) =>
  Math.min(MAX_RETRY_MS, MIN_RETRY_MS * 2 ** Math.min(failures, 5))

const isBridgeEligible = (environmentId: string, targetId: string) =>
  areActiveTeamCapabilitiesKnown() &&
  isDesktopBrowserBridgeCandidate(
    environmentId,
    getSshTargetRegistryStore()?.getTarget(targetId),
    connectionManager
  )

function watchBridgeEligibility(reconcile: () => void): () => void {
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
  return () => {
    offSettings?.()
    offRules()
  }
}

export function createHostedBridge(root: string, control: BackendPortRpc) {
  let installed = false
  let active = false
  let activation = 0
  let reconcileRevision = 0
  let reconcileTimer: ReturnType<typeof setTimeout> | null = null
  let stopWatching: (() => void) | undefined
  const lifecycle = new AbortController()
  const sockets = new Map<string, { targetId?: string; retire(): void }>()

  const bounded = (timeoutMs: number, signal?: AbortSignal) =>
    AbortSignal.any([...(signal ? [signal] : []), lifecycle.signal, AbortSignal.timeout(timeoutMs)])

  const eligible = (environmentId: string, targetId: string) =>
    active && !lifecycle.signal.aborted && isBridgeEligible(environmentId, targetId)

  const retireAll = () => {
    for (const socket of Array.from(sockets.values())) {
      socket.retire()
    }
  }

  function cancelReconcileRetry(): number {
    clearTimeout(reconcileTimer ?? undefined)
    reconcileTimer = null
    return ++reconcileRevision
  }

  function deactivate(gen: number): void {
    if (gen === activation) {
      active = false
      cancelReconcileRetry()
      retireAll()
    }
  }

  const onDisconnect = () => deactivate(activation)
  control.connectionSignal.addEventListener('abort', onDisconnect, { once: true })

  function notify(event: HostedBridgeEvent, failures = 0): void {
    if (!active || lifecycle.signal.aborted) {
      return
    }
    const isReconcile = event.op === 'bridgeReconcile'
    const gen = activation
    const rev = isReconcile ? cancelReconcileRetry() : reconcileRevision
    void control.call(HOSTED_BROWSER_EVENT, event, bounded(BRIDGE_NOTIFY_TIMEOUT_MS)).then(
      (delivered) => delivered !== true && deactivate(gen),
      () => {
        if (control.connectionSignal.aborted) {
          deactivate(gen)
          return
        }
        const retryRev = isReconcile ? rev : cancelReconcileRetry()
        if (
          !active ||
          lifecycle.signal.aborted ||
          gen !== activation ||
          retryRev !== reconcileRevision
        ) {
          return
        }
        reconcileTimer = setTimeout(() => {
          reconcileTimer = null
          if (gen === activation && retryRev === reconcileRevision) {
            notify({ op: 'bridgeReconcile' }, failures + 1)
          }
        }, reconcileRetryDelayMs(failures))
        reconcileTimer.unref?.()
      }
    )
  }

  function sync(environmentId?: string): void {
    if (!active || lifecycle.signal.aborted) {
      return
    }
    for (const [id, socket] of Array.from(sockets.entries())) {
      if (socket.targetId && !eligible(id, socket.targetId)) {
        socket.retire()
      }
    }
    if (areActiveTeamCapabilitiesKnown()) {
      syncDesktopBrowserBridgeUnroutedStatuses(connectionManager, environmentId)
    }
  }

  function reconcile(): void {
    sync()
    notify({ op: 'bridgeReconcile' })
  }

  function dispose(): void {
    lifecycle.abort()
    control.connectionSignal.removeEventListener('abort', onDisconnect)
    active = false
    cancelReconcileRetry()
    stopWatching?.()
    stopWatching = undefined
    if (installed) {
      installed = false
      setDesktopBrowserBridgeControl(null)
    }
    retireAll()
    clearDesktopBrowserBridgeUnroutedStatusCache()
  }

  function install(): () => void {
    if (lifecycle.signal.aborted) {
      return dispose
    }
    installed = true
    setDesktopBrowserBridgeControl({
      reconcile,
      resetEnvironment(environmentId) {
        sockets.get(environmentId)?.retire()
        sync(environmentId)
        notify({ op: 'bridgeReset', environmentId })
      },
      onSharedControlReady: sync
    })
    stopWatching = watchBridgeEligibility(reconcile)
    reconcile()
    return dispose
  }

  async function candidate(environmentId: string, signal: AbortSignal): Promise<string> {
    if (!active || !installed || lifecycle.signal.aborted) {
      throw unavailable('Browser bridge unavailable')
    }
    signal.throwIfAborted()
    const environment = await waitForPromiseWithSignal(
      resolveEnvironment(root, environmentId),
      signal
    )
    signal.throwIfAborted()
    const targetId = getOrcadSshDeployment(environment)?.sshTargetId
    if (!targetId || environment.id !== environmentId || !eligible(environmentId, targetId)) {
      throw unavailable('Browser bridge host unavailable')
    }
    return targetId
  }

  async function query(call: HostedBridgeQuery, signal: AbortSignal) {
    const querySignal = bounded(BRIDGE_QUERY_TIMEOUT_MS, signal)
    querySignal.throwIfAborted()
    if (call.op === 'bridgeSupport') {
      await candidate(call.environmentId, querySignal)
      return supportsDesktopBrowserBridge(root, call.environmentId, querySignal)
    }
    if (!active) {
      active = true
      activation += 1
    }
    cancelReconcileRetry()
    if (!installed) {
      return []
    }
    sync()
    if (!areActiveTeamCapabilitiesKnown()) {
      return []
    }
    const candidates = await waitForPromiseWithSignal(
      listDesktopBrowserBridgeCandidates(root, connectionManager),
      querySignal
    )
    querySignal.throwIfAborted()
    return candidates.filter(({ environmentId, targetId }) => eligible(environmentId, targetId))
  }

  async function open(
    environmentId: string,
    callbacks: RemoteRuntimeTransportSubscriptionCallbacks,
    signal: AbortSignal,
    retire: () => void
  ) {
    signal.throwIfAborted()
    if (lifecycle.signal.aborted || sockets.has(environmentId)) {
      throw unavailable('Browser bridge host unavailable')
    }
    const entry: { targetId?: string; retire(): void } = { retire }
    const release = () => {
      if (sockets.get(environmentId) === entry) {
        sockets.delete(environmentId)
      }
    }
    // A reset must also cancel an open still reading the pairing.
    sockets.set(environmentId, entry)
    signal.addEventListener('abort', release, { once: true })
    const prepareSignal = bounded(BRIDGE_OPEN_PREPARE_TIMEOUT_MS, signal)
    try {
      const targetId = await candidate(environmentId, prepareSignal)
      prepareSignal.throwIfAborted()
      entry.targetId = targetId
      return await attachDesktopBrowserBridge(root, environmentId, callbacks, {
        signal,
        prepareSignal,
        check(current) {
          if (current !== targetId || !eligible(environmentId, targetId)) {
            throw unavailable('Browser bridge host unavailable')
          }
        }
      })
    } catch (error) {
      signal.removeEventListener('abort', release)
      release()
      throw error
    }
  }

  return { install, query, open, dispose }
}
