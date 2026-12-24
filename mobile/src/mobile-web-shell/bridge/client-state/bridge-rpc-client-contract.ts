import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import type { RpcSuccess } from '../../../transport/rpc/rpc-wire-types'
import type { BridgeConnectionPathSource } from '../protocol/bridge-connection-snapshot'
import type { BridgeRpcClientDiagnostic } from './bridge-client-diagnostics'
import type { BridgeClientShellSession } from './bridge-client-shell-session'
import type { BridgeShellSession } from './bridge-client-session'
import type { BridgeHapticsKind } from '../native-capabilities/bridge-haptics-notify'
import type { BridgeNativeVerb } from '../native-capabilities/bridge-native-verbs'
import type { PageBackConsumer, PageBackHold } from '../page-lifecycle/page-back-consumers'
import type { BridgeClearableRouteParam } from '../page-lifecycle/bridge-route-update'
import type { createBridgeClientTerminalKeys } from './bridge-client-terminal-keys'
import type { BridgeSideStripFree } from '../page-geometry/bridge-side-strip-cover'
import type { ConnectorLinkSource } from '../../../../../src/shared/connectors/connector-return-link-url'
import type { BridgeChatDismissZone } from '../page-geometry/bridge-chat-dismiss-zone'

/** The session's listeners, which the page client hands on as its own members. */
export type BridgeShellSessionListeners = Pick<
  BridgeClientShellSession,
  | 'onReady'
  | 'onRouteUpdate'
  | 'onStorageUpdate'
  | 'onSafeAreaInsetsUpdate'
  | 'onKeyboardInsetUpdate'
  | 'onColorSchemeUpdate'
  | 'onUiLocaleUpdate'
  | 'onPageGeometryUpdate'
  | 'onFoldDivisionUpdate'
  | 'onTerminalKeyRailUpdate'
  | 'onHostAreaUpdate'
>

/** Picked rather than spread: the session's `accept` and `close` are the client's alone. */
export function shellSessionListeners(
  session: BridgeClientShellSession
): BridgeShellSessionListeners {
  return {
    onReady: session.onReady,
    onRouteUpdate: session.onRouteUpdate,
    onStorageUpdate: session.onStorageUpdate,
    onSafeAreaInsetsUpdate: session.onSafeAreaInsetsUpdate,
    onKeyboardInsetUpdate: session.onKeyboardInsetUpdate,
    onColorSchemeUpdate: session.onColorSchemeUpdate,
    onUiLocaleUpdate: session.onUiLocaleUpdate,
    onPageGeometryUpdate: session.onPageGeometryUpdate,
    onFoldDivisionUpdate: session.onFoldDivisionUpdate,
    onTerminalKeyRailUpdate: session.onTerminalKeyRailUpdate,
    onHostAreaUpdate: session.onHostAreaUpdate
  }
}

export type BridgeRpcClientOptions = {
  send: (json: string) => void
  onMessage: (handler: (json: string) => void) => () => void
  onDiagnostic?: (diagnostic: BridgeRpcClientDiagnostic) => void
}

export type BridgeRpcClient = RpcClient &
  BridgeConnectionPathSource &
  Required<Pick<RpcClient, 'getShellHostStatus'>> &
  BridgeShellSessionListeners & {
    /**
     * Asks the shell to draw its key rail, while a terminal and its key row are on screen, until the
     * dispose is called; `listener` takes each press. Nothing is sent to a shell without the grant.
     */
    claimTerminalKeyRail: ReturnType<typeof createBridgeClientTerminalKeys>['claim']
    getShellSession: () => BridgeShellSession | null
    // False without navigate lets tap handlers fall back safely instead of throwing into uncaught UI callbacks.
    notifyNavigate: (href: string, replace?: boolean) => boolean
    // The page owns no native history; ask the shell to pop. Missing grant returns false; older shells may also drop the new notify, so callers retain their router fallback.
    notifyNavigateBack: () => boolean
    // False means missing externalLink grant or refused URL; callers must offer another outcome for the tap.
    notifyExternalLink: (url: string) => boolean
    // Use the existing request/id/cap lane but keep native methods inside the bridge’s typed surface; they are device verbs, not catalogued desktop RPCs.
    callNativeVerb: (
      verb: BridgeNativeVerb,
      params: unknown,
      signal?: AbortSignal
    ) => Promise<RpcSuccess>
    // How many more native calls the page-side cap admits now; a caller that must keep call order checks it
    // before posting, since a refusal arrives only as a rejected promise.
    nativeRequestRoom: () => number
    // Only the page can report a painted tree; WebView commit and ready happen before that proof exists.
    notifyPagePainted: () => void
    // Where the page has navigated inside its document, so the shell knows which session it shows.
    notifyPageLocation: (href: string) => void
    // Whether the page lays itself across the side strip, and any span of it left empty; resent on each init.
    notifySideStripCover: (covered: boolean, free?: BridgeSideStripFree | null) => void
    // Claim Back until disposal; invoke consumers newest-first with false fallthrough. Return unhandled presses to the shell so a race with sheet closure cannot swallow navigation.
    claimBack: (consumer: PageBackConsumer, hold?: PageBackHold) => () => void
    // The page's own Back control. True when a claim took it or the shell accepted the pop; false leaves the caller its header path.
    pressBack: () => boolean
    // Declare which connector sources this document is waiting on so the native shell routes return links only here.
    claimConnectorReturns: (sources: readonly ConnectorLinkSource[]) => void
    // Report the focused chat composer bar's bounds for native interactive keyboard dismissal, or null when inactive.
    publishChatDismissZone: (zone: BridgeChatDismissZone | null) => void
    notifyStorageWrite: (key: string, value: string | null) => boolean
    notifyHaptics: (kind: BridgeHapticsKind) => boolean
    // Never throw from error-boundary reporting. False means no frame left; shell load recovery covers reports that cannot be sent, without retrying this fault.
    notifyPageFault: (error: unknown, componentStack?: string | null) => boolean
    // After applying a one-shot param, ask its holder to clear that value (ruling 34). A failed clear is repaired when init delivers the still-held request again.
    clearRouteParam: (param: BridgeClearableRouteParam, value: string) => boolean
  }
