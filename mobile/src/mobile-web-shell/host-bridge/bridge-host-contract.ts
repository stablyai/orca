import type { DesktopBound } from './bridge-host-verdict-hold'
import type { BridgeAppFrame } from '../bridge/page-lifecycle/bridge-app-resumed'
import type {
  ConnectorLinkDeepLink,
  ConnectorLinkSource
} from '#shared/connectors/connector-return-link-url'
import type { HostStatusReply } from '../../transport/hosts/host-status-reply-schema'
import type {
  BridgeTerminalKeyId,
  BridgeTerminalToolbar,
  BridgeTerminalKeyRail
} from '../bridge/native-capabilities/bridge-terminal-key'
import type { BridgePageGeometry } from '../bridge/page-geometry/bridge-page-geometry'
import type {
  TerminalBacklogEnd,
  TerminalBacklogTimers
} from '../host-streams/bridge-terminal-output-backlog'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import type { BridgeSessionBack } from './bridge-host-back'
import type { BridgeRefusal } from '../bridge/protocol/bridge-caps'
import type {
  BridgeColorScheme,
  BridgeInitHost,
  BridgeUiLocale
} from '../bridge/protocol/bridge-envelope'
import type { BridgeAppFacts } from '../bridge/app-page/bridge-app-page'
import type { BridgeInitRoute } from '../bridge/protocol/bridge-init-route'
import type { BridgeClearableRouteParam } from '../bridge/page-lifecycle/bridge-route-update'
import type { BridgeKeyboardMove } from '../bridge/page-geometry/bridge-keyboard-inset'
import type { BridgeSafeAreaInsets } from '../bridge/page-geometry/bridge-safe-area-insets'
import type { BridgeChatDismissZone } from '../bridge/page-geometry/bridge-chat-dismiss-zone'
import type { BridgeFoldDivision } from '../bridge/page-geometry/bridge-fold-division'
import type { BridgeHapticsKind } from '../bridge/native-capabilities/bridge-haptics-notify'
import type { BridgeErrorCapture } from '../bridge/protocol/bridge-error-capture'
import type { PageFaultStacks } from '../bridge/protocol/bridge-page-fault-stacks'
import type { BridgeNativeVerb } from '../bridge/native-capabilities/bridge-native-verbs'
import type { BridgeNotifyRefusal } from '../bridge/protocol/bridge-notify-grants'
import type { PageStorageForInit } from '../page-storage/page-storage-keys'

// Only popped moves the stack; nothing-to-pop means root entry, while pop-pending means a duplicate frame before the queued pop commits.
export type BridgeNavigateBackOutcome = 'popped' | 'nothing-to-pop' | 'pop-pending'

export type BridgeHostDiagnostic =
  | { kind: 'refused'; refusal: BridgeRefusal }
  | { kind: 'post-failed'; error: unknown }
  // Only a leaked view can post after host disposal; log rather than silently hide it.
  | { kind: 'frame-after-dispose' }
  // Notify owes no reply; report forwarding-listener failures locally.
  | { kind: 'notify-failed'; error: unknown }
  // Refuse old-document frames between close and ready; answering could leak them into the next document.
  | { kind: 'frame-after-close' }
  | { kind: 'storage-refused'; key: string }
  // Log and drop notify names not granted to an established session; no reply is owed.
  | { kind: 'notify-refused'; name: string; why: BridgeNotifyRefusal }
  // Back notify has no reply, so log why the native stack did not pop.
  | { kind: 'navigate-back-refused'; why: Exclude<BridgeNavigateBackOutcome, 'popped'> }
  // Serve no session for a protocol-invalid route; sending an init the page rejects would leave it blank.
  | { kind: 'route-refused'; issue: string }
  // Refuse invalid or different-screen route updates locally; no frame reaches the page.
  | { kind: 'route-update-refused'; issue: string }
  // Without the binary grant, subscriptions still carry JSON; this local diagnostic alone explains the refused binary lane.
  | { kind: 'binary-lane-refused'; id: string }
  // Drop oversized/window-exceeding screencast frames without ending the stream; log full event bytes and cumulative loss as the only evidence.
  | { kind: 'binary-frame-dropped'; id: string; bytes: number; dropped: number }
  // Report held-output metrics when a terminal retires; only this local ended distinguishes causes that both cross the wire as overflow.
  | {
      kind: 'terminal-backlog'
      id: string
      coalescedFrames: number
      deliveredFrames: number
      peakPendingBytes: number
      ended: TerminalBacklogEnd | null
    }

export type BridgeHostOptions = {
  client: RpcClient
  // Resolution proves native handoff, never page receipt; reject when no view can accept it.
  post: (json: string) => Promise<void>
  buildId: string
  sessionId: string
  // Required locally but optional on the wire for older shells that send no route.
  route: BridgeInitRoute
  pageRoutes: readonly string[]
  // Keep hops local only if this session covers the target’s manifest grants; absent entries retain the page’s older routing rule.
  pageRouteGrants?: readonly { pathname: string; grants: readonly string[] }[]
  // Grant only this route’s implemented capabilities plus protocol fault; another route’s clipboard grant must not widen this session.
  routeGrants: readonly string[]
  ownsHostArea?: boolean
  /** The status this connection's verdict proved for the document, read at each frame; null holds
   *  desktop-bound requests and subscriptions and reports `handshaking` until it opens. */
  readHostStatus?: () => HostStatusReply | null
  /** A request or subscription bound for another host than this one (a shared agent's, over the
   *  phone's own link), which this connection's verdict doesn't hold. */
  bypassesVerdict?: (message: DesktopBound) => boolean
  /** Settles once `bypassesVerdict` names every frame it will; a frame it names only then leaves the
   *  verdict's hold then. */
  bypassesVerdictSettled?: Promise<void>
  // Inherit handshake state on client-driven rebuild: the session id/page do not change, so no new ready or BridgeShellReplaced arrives.
  sessionEstablished: boolean
  // Inherit the live Back claim alongside handshake state; the page is never told to re-claim after client replacement.
  sessionBack?: BridgeSessionBack
  /** Absent for an app page, which belongs to no computer. */
  host?: BridgeInitHost
  /** Computer bridges on app pages have an ID without desktop page metadata. */
  hostId?: string
  /** Bytes `post` adds to every frame, which native counts against its limit. */
  frameOverheadBytes?: number
  /** Makes this an app page: read at every `init`, so a change needs only `publishAppFacts`. */
  readAppFacts?: () => BridgeAppFacts
  /** Shell can open another native Orca window for the page. */
  windowOpen?: boolean
  /** Shell can also place that window beside this one in split screen. */
  windowSplit?: boolean
  // Default to zero; publishSafeAreaInsets moves system-bar coverage later.
  safeAreaInsets?: BridgeSafeAreaInsets
  // Default to zero; publishKeyboardInset moves native keyboard height later.
  keyboardInset?: number
  // Default to dark; publishColorScheme moves the app's resolved scheme later.
  colorScheme?: BridgeColorScheme
  /** 1 when absent; publishFontScale moves it later. */
  fontScale?: number
  /** The fold splitting the page on a partially folded device. None when absent; moved later with
   *  `publishFoldDivision`. */
  pageGeometry?: BridgePageGeometry
  foldDivision?: BridgeFoldDivision | null
  /** The keys the shell's rail shows beside the page. None when absent; moved later with
   *  `publishTerminalKeyRail`. */
  terminalKeyRail?: BridgeTerminalKeyRail
  // Absent until the shell knows its language; publishUiLocale moves it later.
  uiLocale?: BridgeUiLocale
  // Read identity at forward time because this host outlives renders; replace the page placeholder as init promised or the desktop refuses spoofed sends.
  readClientIdentity: () => string | null
  // Read allowlisted storage synchronously for every init so document reloads include writes made since mount.
  readStorage: () => PageStorageForInit
  onStorageWrite: (key: string, value: string | null) => void
  // Required to honor navigate grants: open targets the page cannot render, replacing this screen when asked.
  onNavigate: (href: string, replace: boolean) => void
  // Serve native verbs only on-device; rejection becomes the page’s request error and never reaches the desktop.
  serveNativeVerb: (verb: BridgeNativeVerb, params: unknown) => Promise<unknown>
  // The envelope already checked URL schemes. Never throw from native frame handling; report device-open failure locally because notify has no reply.
  onExternalLink: (url: string) => void
  // Inject device haptics to keep react-native/expo-haptics out of the protocol module; never throw from native frame handling.
  onHaptic: (kind: BridgeHapticsKind) => void
  // Honor navigate’s Back on the native stack; return the refusal reason for diagnostics because the page gets no reply.
  onNavigateBack: () => BridgeNavigateBackOutcome
  // Required recovery: hash-checked disk bytes will fail again until the shell stops showing the broken generation.
  onPageFault: (error: BridgeErrorCapture, stacks: PageFaultStacks) => void
  // Ready is proof the bundle evaluated; the shell uses it to bound startup instead of waiting forever.
  onPageReady: () => void
  onPagePainted: () => void
  // Required for native interception: only a live claim owns Back. Document-ending paths publish false so callers need not infer staleness.
  onPageBackClaim: (claimed: boolean) => void
  // Where a host-area page from an older desktop navigated inside its own document; the native route never moves for those hops.
  onPageLocation: (href: string, trail?: string[]) => void
  // The page's answer to sendAppResumed: whether reloading it onto a newer build now loses nothing.
  onPageSwapSafe?: (safe: boolean, round: number) => void
  /** The page shows a terminal with its key row, or stopped; false also arrives each time a
   *  document starts or ends, and the page claims again on the `init` that follows. */
  onTerminalKeyRailClaim?: (
    claimed: boolean,
    inputOwner?: string,
    toolbar?: BridgeTerminalToolbar
  ) => void
  /** Connector sources this document is actively waiting on (empty once no trip waits or document ends). */
  onConnectorReturnClaim?: (sources: readonly ConnectorLinkSource[], reassert: boolean) => void
  /** Active chat composer bar bounds for native interactive keyboard dismissal, or null when inactive/document ends. */
  onChatDismissZone?: (zone: BridgeChatDismissZone | null) => void
  /**
   * The page applied a one-shot route param and is asking for it to be erased, naming
   * the value it applied. The holder of that param compares before it clears: a tap that has moved
   * on since leaves a newer value here, and a clear naming the older one is not for it.
   */
  onRouteParamClear: (param: BridgeClearableRouteParam, value: string) => void
  // Escalate invalid shell routes visibly; a page-only console warning would leave a blank document retrying forever.
  onRouteRefused: (issue: string) => void
  onDiagnostic?: (diagnostic: BridgeHostDiagnostic) => void
  // Publish cumulative frame loss; once-per-host diagnostics cannot distinguish one dropped frame from ongoing loss.
  onBinaryFramesDropped?: (total: number) => void
  // Inject timers for tests so they exercise the shipped silence bound without waiting twenty seconds per case.
  terminalTimers?: TerminalBacklogTimers
}

export type BridgeHost = {
  publishStorage: () => void
  /** Re-sends `init` when the verdict opens or closes, so the page reads `connected` and the proven status. */
  publishHostStatus: () => void
  /** Re-sends `init` so an app page reads the app's facts again. */
  publishAppFacts: () => void
  /** The `init` a page starting now would get on `route`, under `sessionId`; null before this page had one. */
  initFor: (sessionId: string, route: BridgeInitRoute) => string | null
  receive: (json: string) => void
  // Hold same-screen param updates even when posting fails; repair from the next ready without delivery tracking. Different pathnames require remount; the page clears consumed params.
  publishRoute: (next: BridgeInitRoute) => void
  publishSafeAreaInsets: (next: BridgeSafeAreaInsets) => void
  /** `motionMs` is how long the keyboard still takes to get there, `move` all of its way; absent when the app cannot say. */
  publishKeyboardInset: (next: number, motionMs?: number, move?: BridgeKeyboardMove) => void
  /** Hands this session a moved fold over the same re-sent `init`. */
  publishPageGeometry: (next: BridgePageGeometry) => void
  publishFoldDivision: (next: BridgeFoldDivision | null) => void
  /** Tells this session the shell's key rail shows or hides, over the same re-sent `init`. */
  publishTerminalKeyRail: (next: BridgeTerminalKeyRail) => void
  publishColorScheme: (next: BridgeColorScheme) => void
  publishFontScale: (next: number) => void
  publishUiLocale: (next: BridgeUiLocale) => void
  /**
   * Hands the page one press on the key rail. False when this session was not granted the rail,
   * which is every page older than it, or when no document holds the view.
   */
  sendTerminalKey: (key: BridgeTerminalKeyId, inputOwner?: string) => boolean
  /**
   * Hands the page one Back press. False when this document never said it takes one, which is
   * every page older than the frame; the caller then leaves the key to the navigator.
   */
  sendBack: () => boolean
  /** Tells a page that reads it that the app is leaving the foreground, or is back from the
   *  background (it answers through onPageSwapSafe); nothing for older pages. */
  sendAppFrame: (frame: BridgeAppFrame) => void
  /** Hands the page one "Open Orca" connector return link. False for older pages or an undeliverable view. */
  sendConnectorReturn: (link: ConnectorLinkDeepLink) => boolean
  // Transfer the session’s Back state on client-driven host rebuild; the mounted page never reclaims it. Ending sessions simply discard it.
  readSessionBack: () => BridgeSessionBack
  dispose: () => void
}
