import { createBridgeInitFrame } from '../bridge/protocol/bridge-init-frame'
import type { BridgeConnectionSnapshot } from '../bridge/protocol/bridge-connection-snapshot'
import { pageStorageForReader } from '../page-storage/page-storage-keys'
import type { BridgePageReaders } from './bridge-page-readers'
import type { createBridgeHostRoute } from './bridge-host-route'
import type { BridgeHostOptions } from './bridge-host-contract'

export function createBridgeHostInit(args: {
  options: BridgeHostOptions
  routes: ReturnType<typeof createBridgeHostRoute>
  readers: BridgePageReaders
  snapshot: () => BridgeConnectionSnapshot
  postJson: (json: string) => Promise<boolean>
  deliverable: () => boolean
  startInit: () => string | null
  granted: readonly string[]
  routeGrants: BridgeHostOptions['pageRouteGrants']
}) {
  const { routes, readers, options } = args
  // Read current route and storage synchronously so the first render sees the committed document.
  return function sendInit(refreshTerminalShortcuts = false): void {
    const route = routes.current()
    if (
      route === null ||
      (refreshTerminalShortcuts && !args.deliverable()) ||
      !readers.accepts(route)
    ) {
      return
    }
    const jiraSetupStamp = args.startInit()
    void args.postJson(
      JSON.stringify(
        createBridgeInitFrame({
          sessionId: options.sessionId,
          buildId: options.buildId,
          connection: args.snapshot(),
          route,
          safeAreaInsets: routes.safeAreaInsets(),
          keyboardInset: routes.keyboardInset(),
          pageGeometry: routes.pageGeometry(),
          foldDivision: routes.foldDivision(),
          terminalKeyRail: routes.terminalKeyRail(),
          colorScheme: routes.colorScheme(),
          uiLocale: routes.uiLocale(),
          pageRoutes: options.pageRoutes,
          ...(args.routeGrants ? { pageRouteGrants: args.routeGrants } : {}),
          granted: args.granted,
          host: options.host,
          ownsHostArea: options.ownsHostArea === true,
          hostStatus: options.readHostStatus?.() ?? null,
          ...(jiraSetupStamp ? { jiraSetupStamp } : {}),
          ...pageStorageForReader(options.readStorage(), readers.storageKeys),
          refreshTerminalShortcuts
        })
      )
    )
  }
}
