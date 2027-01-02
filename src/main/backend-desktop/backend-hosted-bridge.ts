import {
  HOSTED_BROWSER,
  type HostedBridgeCandidate,
  type HostedBridgeEvent,
  type HostedBridgeQuery
} from '#shared/backend/backend-hosted-browser'
import { RemoteRuntimeClientError } from '#shared/remote-runtime/remote-runtime-client-error'
import type { RemoteRuntimeTransportSubscriptionCallbacks } from '#shared/remote-runtime/requests/remote-runtime-subscription-contract'
import type {
  DesktopBrowserBridgeManager,
  DesktopBrowserBridgeManagerDeps
} from '../browser/desktop-browser-bridge/desktop-browser-bridge-manager'
import {
  allowDesktopBrowserBridgeHost,
  desktopBrowserBridgeStops,
  isDesktopBrowserBridgeHostStopped,
  setDesktopBrowserBridgeControl
} from '../runtime/desktop-browser-bridge/desktop-browser-bridge-reconcile'
import type { HostedBrowserBackend, HostedSubscription } from './backend-hosted-browser'

const BRIDGE_QUERY_TIMEOUT_MS = 20_000
const BRIDGE_ATTACH_TIMEOUT_MS = 45_000
const BRIDGE_DISPATCH_MAX_TIMEOUT_MS = 60 * 60_000

const unavailable = (message: string) =>
  new RemoteRuntimeClientError('remote_runtime_unavailable', message)

export function createHostedBridge(
  backend: HostedBrowserBackend,
  openHostedSubscription: (
    request: { op: 'bridge'; environmentId: string },
    callbacks: RemoteRuntimeTransportSubscriptionCallbacks,
    signal?: AbortSignal
  ) => Promise<HostedSubscription>,
  listen: (listener: ((event: HostedBridgeEvent) => boolean) | undefined) => void
) {
  const targets = new Map<string, string>()
  const openingByEnv = new Map<string, AbortController>()
  const disposed = new AbortController()

  function abortOpening(environmentId: string): void {
    openingByEnv.get(environmentId)?.abort()
    openingByEnv.delete(environmentId)
  }

  function abortAllOpenings(): void {
    for (const opening of openingByEnv.values()) {
      opening.abort()
    }
    openingByEnv.clear()
  }

  function check(environmentId: string): void {
    const targetId = targets.get(environmentId)
    if (disposed.signal.aborted || !targetId || isDesktopBrowserBridgeHostStopped(targetId)) {
      throw unavailable('Browser bridge host unavailable')
    }
  }

  async function queryHostedBridge<T>(
    request: HostedBridgeQuery,
    signal?: AbortSignal
  ): Promise<T> {
    const { connected, incarnation } = backend.getConnectionState()
    if (disposed.signal.aborted || !connected) {
      throw unavailable('Browser host disconnected')
    }
    signal?.throwIfAborted()
    const timeoutMs =
      request.op === 'bridgeDispatch' ? BRIDGE_DISPATCH_MAX_TIMEOUT_MS : BRIDGE_QUERY_TIMEOUT_MS
    const callSignal = AbortSignal.any([
      ...(signal ? [signal] : []),
      disposed.signal,
      AbortSignal.timeout(timeoutMs)
    ])
    const result = await backend.callRuntimeControl(HOSTED_BROWSER, request, callSignal)
    const now = backend.getConnectionState()
    if (disposed.signal.aborted || !now.connected || now.incarnation !== incarnation) {
      throw unavailable('Browser host disconnected')
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Private backend control port answers the matching bridge query.
    return result as T
  }

  const deps: Pick<
    DesktopBrowserBridgeManagerDeps,
    'listCandidates' | 'canRetryList' | 'supportsBridge' | 'subscribe'
  > = {
    async listCandidates() {
      const candidates = await queryHostedBridge<HostedBridgeCandidate[]>({
        op: 'candidates',
        ...desktopBrowserBridgeStops()
      })
      for (const [envId, targetId] of Array.from(targets.entries())) {
        if (isDesktopBrowserBridgeHostStopped(targetId)) {
          targets.delete(envId)
        }
      }
      const current = candidates.filter((c) => !isDesktopBrowserBridgeHostStopped(c.targetId))
      for (const { environmentId, targetId } of current) {
        targets.set(environmentId, targetId)
      }
      return current
    },
    canRetryList: () => backend.getConnectionState().connected,
    async supportsBridge(environmentId) {
      check(environmentId)
      return queryHostedBridge<boolean>({ op: 'bridgeSupport', environmentId })
    },
    subscribe: (environmentId) => async (callbacks) => {
      check(environmentId)
      abortOpening(environmentId)
      const opening = new AbortController()
      openingByEnv.set(environmentId, opening)
      const openSignal = AbortSignal.any([
        disposed.signal,
        opening.signal,
        AbortSignal.timeout(BRIDGE_ATTACH_TIMEOUT_MS)
      ])
      try {
        return await openHostedSubscription({ op: 'bridge', environmentId }, callbacks, openSignal)
      } finally {
        if (openingByEnv.get(environmentId) === opening) {
          openingByEnv.delete(environmentId)
        }
      }
    }
  }

  function bind(manager: DesktopBrowserBridgeManager): void {
    const resetEnv = (environmentId: string) => {
      abortOpening(environmentId)
      targets.delete(environmentId)
      manager.resetEnvironment(environmentId)
    }

    listen((event) => {
      if (disposed.signal.aborted || !backend.getConnectionState().connected) {
        return false
      }
      switch (event.op) {
        case 'bridgeReconcile':
          manager.reconcile()
          return true
        case 'bridgeReset':
          resetEnv(event.environmentId)
          return true
        case 'bridgeAllowed':
          allowDesktopBrowserBridgeHost(event.targetId, event.revision)
          return true
      }
    })

    const offConnection = backend.onConnectionStateChanged(({ connected }) => {
      if (disposed.signal.aborted) {
        return
      }
      if (!connected) {
        abortAllOpenings()
        return
      }
      manager.resetUnattached()
    })

    setDesktopBrowserBridgeControl({
      reconcile: () => manager.reconcile(),
      resetEnvironment: resetEnv,
      onStopped(targetId) {
        let reset = false
        for (const [id, target] of Array.from(targets.entries())) {
          if (target === targetId) {
            resetEnv(id)
            reset = true
          }
        }
        // A repeated Stop still advances the per-host revision the backend echoes on re-enable.
        if (!reset) {
          manager.reconcile()
        }
      },
      dispose() {
        if (disposed.signal.aborted) {
          return
        }
        disposed.abort()
        abortAllOpenings()
        offConnection()
        listen(undefined)
        targets.clear()
        setDesktopBrowserBridgeControl(null)
        manager.dispose()
      }
    })

    manager.reconcile()
  }

  return { deps, bind, query: queryHostedBridge }
}
