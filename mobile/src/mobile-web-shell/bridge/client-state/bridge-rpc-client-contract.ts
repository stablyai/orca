import type { BotChatsLeft } from '../page-lifecycle/bridge-bot-chats-left'
import type { ThreadPutAside } from '../page-lifecycle/bridge-thread-put-aside'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import type { RpcSuccess } from '../../../transport/rpc/rpc-wire-types'
import type { BridgeConnectionPathSource } from '../protocol/bridge-connection-snapshot'
import type { BridgeRpcClientDiagnostic } from './bridge-client-diagnostics'
import type { BridgeShellSessionListeners } from './bridge-client-shell-session'
import type { BridgeShellSession } from './bridge-client-session'
import type { BridgeHapticsKind } from '../native-capabilities/bridge-haptics-notify'
import type { BridgeNativeVerb } from '../native-capabilities/bridge-native-verbs'
import type { PageBackConsumer, PageBackHold } from '../page-lifecycle/page-back-consumers'
import type { BridgeClearableRouteParam } from '../page-lifecycle/bridge-route-update'
import type { createBridgeClientTerminalKeys } from './bridge-client-terminal-keys'
import type { ConnectorLinkSource } from '#shared/connectors/connector-return-link-url'
import type { BridgeChatDismissZone } from '../page-geometry/bridge-chat-dismiss-zone'
import type { BridgeBackSwipe } from '../native-capabilities/bridge-back-swipe'

export type BridgeRpcClientOptions = {
  send: (json: string) => void
  onMessage: (handler: (json: string) => void) => () => void
  onDiagnostic?: (diagnostic: BridgeRpcClientDiagnostic) => void
  /** Bytes `send` adds to every frame, which the app counts against its limit. */
  frameOverheadBytes?: number
  /** Paired host id when this bridge targets a specific computer in an app page. */
  hostId?: string
  /** This document was loaded ahead of its screen, which will show `pathname`. */
  onParked?: (pathname: string) => void
  /** Back was pressed; runs before the page acts on it. */
  onBack?: () => void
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
    /** Each step of the iOS edge swipe, for the page's stack to follow; only a shell granted `backSwipeProgress` sends them. */
    followBackSwipe: (follower: (swipe: BridgeBackSwipe) => void) => () => void
    /** Whether that swipe's Back would only pop the page's stack off its top screen `scope`, so the stack may follow the finger. */
    backSwipePopsStack: (scope: string | null) => boolean
    getShellSession: () => BridgeShellSession | null
    // False without navigate lets tap handlers fall back safely instead of throwing into uncaught UI callbacks.
    notifyNavigate: (href: string, replace?: boolean) => boolean
    // The page owns no native history; ask the shell to pop. Missing grant returns false; older shells may also drop the new notify, so callers retain their router fallback.
    notifyNavigateBack: () => boolean
    // False means missing externalLink grant or refused URL; callers must offer another outcome for the tap.
    notifyExternalLink: (url: string) => boolean
    // False when the shell can't show it, so the session must say it itself.
    notifyThreadPutAside: (thread: ThreadPutAside) => boolean
    // Does nothing in an app from before this.
    notifyBotChatsLeft: (left: BotChatsLeft) => void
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
    // Where the page has navigated inside its document, so the shell knows which session it shows; `trail` is its whole stack.
    notifyPageLocation: (href: string, trail?: string[]) => void
    // Claim Back until disposal; invoke consumers newest-first with false fallthrough. Return unhandled presses to the shell so a race with sheet closure cannot swallow navigation.
    claimBack: (consumer: PageBackConsumer, hold?: PageBackHold) => () => void
    // Declare which connector sources this document is waiting on so the native shell routes return links only here.
    claimConnectorReturns: (sources: readonly ConnectorLinkSource[]) => void
    // Report the focused chat composer bar's bounds for native interactive keyboard dismissal, or null when inactive.
    publishChatDismissZone: (zone: BridgeChatDismissZone | null) => void
    notifyStorageWrite: (key: string, value: string | null) => boolean
    notifyHaptics: (kind: BridgeHapticsKind) => boolean
    // Never throw from error-boundary reporting. False means no frame left; shell load recovery covers reports that cannot be sent, without retrying this fault.
    notifyPageFault: (error: unknown, componentStack?: string | null, contained?: true) => boolean
    // After applying a one-shot param, ask its holder to clear that value. A failed clear is repaired when init delivers the still-held request again.
    clearRouteParam: (param: BridgeClearableRouteParam, value: string) => boolean
  }
