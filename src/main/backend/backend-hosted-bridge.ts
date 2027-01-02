import {
  HOSTED_BROWSER_EVENT,
  type HostedBridgeEvent,
  type HostedBridgeQuery
} from '#shared/backend/backend-hosted-browser'
import type { BackendPortRpc } from '#shared/backend/backend-port-rpc'
import { DESKTOP_BROWSER_BRIDGE_UNAVAILABLE_CODE } from '#shared/browser/client-hosting/desktop-browser-bridge-protocol'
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
import {
  copyDesktopBrowserBridgeStops,
  desktopBrowserBridgeStopRevision,
  setDesktopBrowserBridgeControl
} from '../runtime/desktop-browser-bridge/desktop-browser-bridge-reconcile'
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
import { runInRemoteCliBrowserScope } from '../runtime/desktop-browser-bridge/remote-cli-browser-scope'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { RpcDispatcher } from '../runtime/rpc/dispatcher'
import { connectionManager, persistedStore } from '../ssh/application/ssh-application-context'
import { getSshTargetRegistryStore } from '../ssh/targets/ssh-target-registry'
import { isRuntimeOwnedSshTarget } from '../ssh/targets/ssh-target-runtime-ownership'

const BRIDGE_NOTIFY_TIMEOUT_MS = 15_000
const BRIDGE_QUERY_TIMEOUT_MS = 20_000
const BRIDGE_OPEN_PREPARE_TIMEOUT_MS = 30_000
const BRIDGE_DISPATCH_MAX_TIMEOUT_MS = 60 * 60_000
const MAX_NOTICED_HOSTS = 200
const MIN_RETRY_MS = 2_000
const MAX_RETRY_MS = 60_000

const unavailable = (message: string) =>
  new RemoteRuntimeClientError('remote_runtime_unavailable', message)

type BridgeSocketEntry = { targetId?: string; signal: AbortSignal; retire(): void }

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

function handleBridgeMutationOrPage(
  call: Extract<HostedBridgeQuery, { op: 'bridgePage' | 'bridgeNotice' | 'bridgeDisallow' }>,
  state: {
    runtime: OrcaRuntimeService | undefined
    sockets: Map<string, BridgeSocketEntry>
    eligible: (environmentId: string, targetId: string) => boolean
    reconcile: () => void
    signal: AbortSignal
  }
) {
  if (call.op === 'bridgeNotice') {
    const noticed = persistedStore?.getSettings().desktopBrowserBridgeNoticedTargetIds ?? []
    if (!noticed.includes(call.targetId)) {
      persistedStore?.updateSettings({
        desktopBrowserBridgeNoticedTargetIds: [...noticed, call.targetId].slice(-MAX_NOTICED_HOSTS)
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
    state.reconcile()
    return true
  }
  const socket = state.sockets.get(call.environmentId)
  if (
    !state.runtime ||
    !socket ||
    socket.targetId !== call.targetId ||
    !state.eligible(call.environmentId, call.targetId)
  ) {
    throw unavailable('Browser bridge host unavailable')
  }
  const pageSignal = AbortSignal.any([state.signal, socket.signal])
  pageSignal.throwIfAborted()
  return waitForPromiseWithSignal(state.runtime.browserTabList({}), pageSignal).then(({ tabs }) => {
    pageSignal.throwIfAborted()
    return (
      tabs.find((tab) => tab.browserPageId === call.page)?.browserPageId ??
      tabs.find((tab) => tab.unifiedTabId === call.page)?.browserPageId ??
      call.page
    )
  })
}

async function dispatchBridgeCall(
  call: Extract<HostedBridgeQuery, { op: 'bridgeDispatch' }>,
  signal: AbortSignal,
  sockets: Map<string, BridgeSocketEntry>,
  getRuntime: () => OrcaRuntimeService | undefined,
  getDispatcher: (
    runtime: OrcaRuntimeService,
    create: (r: OrcaRuntimeService) => RpcDispatcher
  ) => RpcDispatcher,
  eligible: (environmentId: string, targetId: string) => boolean,
  bounded: (timeoutMs: number, signal?: AbortSignal) => AbortSignal
) {
  const stopped = () => ({
    ok: false as const,
    error: {
      code: DESKTOP_BROWSER_BRIDGE_UNAVAILABLE_CODE,
      message: 'The Orca desktop stopped sharing its browser before this command ran.'
    }
  })
  const { environmentId, targetId } = call.controller
  const socket = sockets.get(environmentId)
  if (
    !getRuntime() ||
    !socket ||
    socket.targetId !== targetId ||
    !eligible(environmentId, targetId)
  ) {
    return stopped()
  }
  const revoked = bounded(BRIDGE_DISPATCH_MAX_TIMEOUT_MS, AbortSignal.any([signal, socket.signal]))
  if (revoked.aborted) {
    return stopped()
  }
  const rpc =
    await import('../browser/desktop-browser-bridge/desktop-browser-bridge-rpc-dispatcher')
  const runtime = getRuntime()
  if (
    !runtime ||
    sockets.get(environmentId) !== socket ||
    socket.targetId !== targetId ||
    !eligible(environmentId, targetId) ||
    revoked.aborted
  ) {
    return stopped()
  }
  const current = getDispatcher(runtime, rpc.createDesktopBrowserBridgeRpcDispatcher)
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

async function resolveBridgeCandidate(
  root: string,
  environmentId: string,
  signal: AbortSignal,
  eligible: (environmentId: string, targetId: string) => boolean
): Promise<string> {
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

async function listBridgeCandidates(
  root: string,
  eligible: (environmentId: string, targetId: string) => boolean,
  signal: AbortSignal
) {
  if (!areActiveTeamCapabilitiesKnown()) {
    return []
  }
  const candidates = await waitForPromiseWithSignal(
    listDesktopBrowserBridgeCandidates(root, connectionManager),
    signal
  )
  signal.throwIfAborted()
  const targets = getSshTargetRegistryStore()
  return candidates
    .filter(({ environmentId, targetId }) => eligible(environmentId, targetId))
    .map((entry) => {
      const target = targets?.getTarget(entry.targetId)
      return { ...entry, canDisallow: target !== undefined && !isRuntimeOwnedSshTarget(target) }
    })
}

export function createHostedBridge(root: string, control: BackendPortRpc) {
  let runtime: OrcaRuntimeService | undefined
  let dispatcher: RpcDispatcher | undefined
  let active = false
  let activation = 0
  let reconcileTimer: ReturnType<typeof setTimeout> | undefined
  let stopWatching: (() => void) | undefined
  const lifecycle = new AbortController()
  const sockets = new Map<string, BridgeSocketEntry>()

  const bounded = (timeoutMs: number, signal?: AbortSignal) =>
    AbortSignal.any([...(signal ? [signal] : []), lifecycle.signal, AbortSignal.timeout(timeoutMs)])

  const eligible = (environmentId: string, targetId: string) =>
    active &&
    !lifecycle.signal.aborted &&
    areActiveTeamCapabilitiesKnown() &&
    isDesktopBrowserBridgeCandidate(
      environmentId,
      getSshTargetRegistryStore()?.getTarget(targetId),
      connectionManager
    )

  const retireAll = () => {
    for (const socket of Array.from(sockets.values())) {
      socket.retire()
    }
  }

  function notify(event: HostedBridgeEvent, failures = 0): void {
    if (!active || lifecycle.signal.aborted) {
      return
    }
    clearTimeout(reconcileTimer)
    const gen = activation
    void control.call(HOSTED_BROWSER_EVENT, event, bounded(BRIDGE_NOTIFY_TIMEOUT_MS)).then(
      (delivered) => {
        if (delivered !== true && gen === activation) {
          active = false
          retireAll()
        }
      },
      () => {
        if (!active || gen !== activation) {
          return
        }
        const retryEvent: HostedBridgeEvent =
          event.op === 'bridgeAllowed' &&
          desktopBrowserBridgeStopRevision(event.targetId) === event.revision
            ? event
            : { op: 'bridgeReconcile' }
        clearTimeout(reconcileTimer)
        reconcileTimer = setTimeout(
          () => notify(retryEvent, failures + 1),
          Math.min(MAX_RETRY_MS, MIN_RETRY_MS * 2 ** Math.min(failures, 5))
        )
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
    active = false
    clearTimeout(reconcileTimer)
    stopWatching?.()
    stopWatching = undefined
    if (runtime) {
      runtime = undefined
      dispatcher = undefined
      setDesktopBrowserBridgeControl(null)
    }
    retireAll()
    clearDesktopBrowserBridgeUnroutedStatusCache()
  }

  function install(service: OrcaRuntimeService): () => void {
    if (lifecycle.signal.aborted) {
      return dispose
    }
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
        const stopRevision = desktopBrowserBridgeStopRevision(targetId)
        if (stopRevision !== undefined) {
          notify({ op: 'bridgeAllowed', targetId, revision: stopRevision })
        }
      }
    })
    stopWatching = watchBridgeEligibility(reconcile)
    reconcile()
    return dispose
  }

  const candidate = (environmentId: string, signal: AbortSignal): Promise<string> => {
    if (!active || !runtime || lifecycle.signal.aborted) {
      throw unavailable('Browser bridge unavailable')
    }
    return resolveBridgeCandidate(root, environmentId, signal, eligible)
  }

  async function query(call: HostedBridgeQuery, signal: AbortSignal) {
    if (call.op === 'bridgeDispatch') {
      return dispatchBridgeCall(
        call,
        signal,
        sockets,
        () => runtime,
        (s, create) => (dispatcher ??= create(s)),
        eligible,
        bounded
      )
    }
    const querySignal = bounded(BRIDGE_QUERY_TIMEOUT_MS, signal)
    querySignal.throwIfAborted()
    if (call.op === 'bridgePage' || call.op === 'bridgeNotice' || call.op === 'bridgeDisallow') {
      return handleBridgeMutationOrPage(call, {
        runtime,
        sockets,
        eligible,
        reconcile,
        signal: querySignal
      })
    }
    if (call.op === 'bridgeSupport') {
      await candidate(call.environmentId, querySignal)
      return supportsDesktopBrowserBridge(root, call.environmentId, querySignal)
    }
    if (!active) {
      active = true
      activation += 1
    }
    copyDesktopBrowserBridgeStops(call)
    if (!runtime) {
      return []
    }
    sync()
    return listBridgeCandidates(root, eligible, querySignal)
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
    const entry: BridgeSocketEntry = { signal, retire }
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
