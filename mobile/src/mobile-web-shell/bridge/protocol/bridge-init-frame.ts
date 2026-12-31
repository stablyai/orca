import {
  EMPTY_PAGE_GEOMETRY,
  samePageGeometry,
  type BridgePageGeometry
} from '../page-geometry/bridge-page-geometry'
import { BRIDGE_MAX_PENDING_REQUESTS, BRIDGE_MAX_SUBSCRIPTIONS } from './bridge-caps'
import { MOBILE_WEB_SHELL_GRANTS } from '../../routing/page-route-policy'
import { BRIDGE_PROTOCOL_VERSION, BRIDGE_SHELL_GRANTS } from './bridge-frame-fields'
import type {
  BridgeColorScheme,
  BridgeHostMessage,
  BridgeInitHost,
  BridgeUiLocale
} from './bridge-envelope'
import type { BridgeAppFacts } from '../app-page/bridge-app-page'
import type { BridgeConnectionSnapshot } from './bridge-connection-snapshot'
import type { BridgeInitRoute } from './bridge-init-route'
import {
  sameSafeAreaInsets,
  ZERO_SAFE_AREA_INSETS,
  type BridgeSafeAreaInsets
} from '../page-geometry/bridge-safe-area-insets'
import type { BridgeFoldDivision } from '../page-geometry/bridge-fold-division'
import type { BridgeKeyboardMove } from '../page-geometry/bridge-keyboard-inset'
import type { BridgeTerminalKeyRail } from '../native-capabilities/bridge-terminal-key'
import type { HostStatusReply } from '../../../transport/hosts/host-status-reply-schema'
import { isCompleteShellHostStatus } from '../../../transport/connection/proven-host-status'

// Grant the intersection of implemented capabilities and route declarations, plus protocol fault. Use the same resolved list for init and enforcement; new names need no version bump.
export const BRIDGE_NATIVE_GRANTS: readonly string[] = [
  ...BRIDGE_SHELL_GRANTS,
  ...MOBILE_WEB_SHELL_GRANTS
]

export function createBridgeInitFrame(args: {
  sessionId: string
  buildId: string
  connection: BridgeConnectionSnapshot
  route: BridgeInitRoute
  pageRoutes: readonly string[]
  safeAreaInsets?: BridgeSafeAreaInsets
  keyboardInset?: number
  keyboardMotionMs?: number
  keyboardMove?: BridgeKeyboardMove
  /** The fold splitting the page, in its px; null or absent when none does. */
  pageGeometry?: BridgePageGeometry
  foldDivision?: BridgeFoldDivision | null
  /** The keys the shell's rail shows beside the page; omitted while none does. */
  terminalKeyRail?: BridgeTerminalKeyRail
  colorScheme?: BridgeColorScheme
  fontScale?: number
  uiLocale?: BridgeUiLocale
  // Omit absent manifest pairs so older routing behavior remains available.
  pageRouteGrants?: readonly { pathname: string; grants: readonly string[] }[]
  granted: readonly string[]
  /** Absent for an app page, which belongs to no computer. */
  host?: BridgeInitHost
  app?: BridgeAppFacts
  storage: Readonly<Record<string, string>>
  refreshTerminalShortcuts?: boolean
  storageWriteId?: number
  /** The allowlisted keys whose app-side value is over the page's cap, so `storage` has none.
   *  The page refuses its own writes to these rather than replacing the device's.
   *  Absent and empty are the same answer: nothing of the app's was left out. */
  storageOversize?: readonly string[]
  ownsHostArea?: boolean
  hostStatus?: HostStatusReply | null
}): Extract<BridgeHostMessage, { type: 'init' }> {
  return {
    v: BRIDGE_PROTOCOL_VERSION,
    type: 'init',
    sessionId: args.sessionId,
    buildId: args.buildId,
    connection: args.connection,
    grants: {
      rpc: {
        maxPendingRequests: BRIDGE_MAX_PENDING_REQUESTS,
        maxSubscriptions: BRIDGE_MAX_SUBSCRIPTIONS
      },
      // Copy grants so the emitted frame cannot mutate the host’s enforcement list.
      native: [...args.granted]
    },
    route: args.route,
    ...(args.safeAreaInsets === undefined ||
    sameSafeAreaInsets(args.safeAreaInsets, ZERO_SAFE_AREA_INSETS)
      ? {}
      : { safeAreaInsets: { ...args.safeAreaInsets } }),
    ...(args.keyboardInset === undefined || args.keyboardInset === 0
      ? {}
      : { keyboardInset: args.keyboardInset }),
    ...(args.keyboardMotionMs === undefined ? {} : { keyboardMotionMs: args.keyboardMotionMs }),
    ...(args.keyboardMove === undefined ? {} : { keyboardMove: args.keyboardMove }),
    ...(args.pageGeometry === undefined || samePageGeometry(args.pageGeometry, EMPTY_PAGE_GEOMETRY)
      ? {}
      : {
          pageGeometry: {
            ...args.pageGeometry,
            occlusions: args.pageGeometry.occlusions.map((rect) => ({ ...rect }))
          }
        }),
    ...(args.foldDivision === undefined || args.foldDivision === null
      ? {}
      : { foldDivision: { ...args.foldDivision } }),
    ...(args.refreshTerminalShortcuts ? { refreshTerminalShortcuts: true } : {}),
    ...(args.terminalKeyRail === undefined || args.terminalKeyRail.length === 0
      ? {}
      : { terminalKeyRail: [...args.terminalKeyRail] }),
    // Omit dark: it is what pages assume when an older shell sends nothing.
    ...(args.colorScheme === 'light' ? { colorScheme: 'light' as const } : {}),
    ...(args.fontScale === undefined || args.fontScale === 1 ? {} : { fontScale: args.fontScale }),
    // Sent even for English: an absent field lets the page fall back to the WebView's language.
    ...(args.uiLocale === undefined ? {} : { uiLocale: args.uiLocale }),
    pageRoutes: [...args.pageRoutes],
    // Copy entries so no frame retains access to the shell’s held route-grant objects.
    ...(args.pageRouteGrants === undefined
      ? {}
      : {
          pageRouteGrants: args.pageRouteGrants.map((entry) => ({
            pathname: entry.pathname,
            grants: [...entry.grants]
          }))
        }),
    ...(args.host === undefined ? {} : { host: args.host }),
    ...(args.app === undefined ? {} : { app: args.app }),
    // Copy storage too; held shell state must not be reachable through emitted frames.
    storage: { ...args.storage },
    scopedAnnotations: true,
    chatRecovery: true,
    ...(args.storageWriteId === undefined ? {} : { storageWriteId: args.storageWriteId }),
    // Omit empty additive fields to preserve previously recorded wire frames.
    ...(args.storageOversize === undefined || args.storageOversize.length === 0
      ? {}
      : { storageOversize: [...args.storageOversize] }),
    ...(args.ownsHostArea === true ? { ownsHostArea: true } : {}),
    ...(args.hostStatus ? { hostStatus: { ...args.hostStatus } } : {}),
    ...(isCompleteShellHostStatus(args.hostStatus) ? { hostStatusComplete: true } : {})
  }
}
