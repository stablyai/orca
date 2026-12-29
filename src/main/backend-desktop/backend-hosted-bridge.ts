import type {
  HostedBridgeCandidate,
  HostedBridgeQuery,
  HostedBridgeEvent
} from '#shared/backend/backend-hosted-browser'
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
import type {
  RemoteRuntimeTransportSubscription,
  RemoteRuntimeTransportSubscriptionCallbacks
} from '#shared/remote-runtime/requests/remote-runtime-subscription-contract'

export function createHostedBridge(
  queryHostedBridge: <T>(request: HostedBridgeQuery) => Promise<T>,
  openHostedSubscription: (
    request: { op: 'bridge'; environmentId: string },
    callbacks: RemoteRuntimeTransportSubscriptionCallbacks
  ) => Promise<RemoteRuntimeTransportSubscription & { activate(): void }>,
  listen: (listener: ((event: HostedBridgeEvent) => void) | undefined) => void
) {
  let targets = new Map<string, string>()
  let generation = 0
  function check(environmentId: string) {
    const targetId = targets.get(environmentId)
    if (!targetId || isDesktopBrowserBridgeHostStopped(targetId)) {
      throw new Error('Browser bridge host unavailable')
    }
  }
  const deps: Pick<
    DesktopBrowserBridgeManagerDeps,
    'listCandidates' | 'supportsBridge' | 'subscribe'
  > = {
    async listCandidates() {
      const attempt = ++generation
      const candidates = await queryHostedBridge<HostedBridgeCandidate[]>({
        op: 'candidates',
        ...desktopBrowserBridgeStops()
      })
      const current = candidates.filter(
        (candidate) => !isDesktopBrowserBridgeHostStopped(candidate.targetId)
      )
      if (attempt === generation) {
        targets = new Map(current.map(({ environmentId, targetId }) => [environmentId, targetId]))
      }
      return current
    },
    async supportsBridge(environmentId) {
      check(environmentId)
      return queryHostedBridge<boolean>({ op: 'bridgeSupport', environmentId })
    },
    subscribe: (environmentId) => async (callbacks) => {
      check(environmentId)
      const subscription = await openHostedSubscription({ op: 'bridge', environmentId }, callbacks)
      // Let the connection install sendRequest before releasing events that beat the open reply.
      setImmediate(subscription.activate)
      return subscription
    }
  }
  function bind(manager: DesktopBrowserBridgeManager) {
    listen((event) => {
      switch (event.op) {
        case 'bridgeReconcile':
          manager.reconcile()
          break
        case 'bridgeReset':
          manager.resetEnvironment(event.environmentId)
          break
        case 'bridgeAllowed':
          allowDesktopBrowserBridgeHost(event.targetId, event.revision)
          break
      }
    })
    setDesktopBrowserBridgeControl({
      reconcile: () => manager.reconcile(),
      resetEnvironment: (id) => manager.resetEnvironment(id),
      onStopped(targetId) {
        for (const [id, target] of targets) {
          if (target === targetId) {
            manager.resetEnvironment(id)
            return
          }
        }
        // A repeated Stop still advances the revision the core echoes on re-enable.
        manager.reconcile()
      },
      dispose() {
        listen(undefined)
        targets.clear()
        setDesktopBrowserBridgeControl(null)
        manager.dispose()
      }
    })
    manager.reconcile()
  }
  return { deps, bind }
}
