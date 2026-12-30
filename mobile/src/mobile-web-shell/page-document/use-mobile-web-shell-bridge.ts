import { useShellBridgeView, type MobileDocPreviewRequestHandler } from './use-shell-bridge-view'
import { BRIDGE_DOC_PREVIEW_VERB } from '../bridge/native-capabilities/bridge-doc-preview-verb'
import { availableNativeGrants } from '../native-capabilities/shell-doc-preview'
import type { HostStatusReply } from '../../transport/hosts/host-status-reply-schema'
import type {
  ConnectorLinkDeepLink,
  ConnectorLinkSource
} from '../../../../src/shared/connectors/connector-return-link-url'
import type {
  BridgeTerminalToolbar,
  BridgeTerminalKeyId,
  BridgeTerminalKeyRail
} from '../bridge/native-capabilities/bridge-terminal-key'
import type { BridgePageGeometry } from '../bridge/page-geometry/bridge-page-geometry'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type {
  MobileWebShellBridgeMessagePayload,
  OrcaMobileWebShellViewHandle,
  OrcaMobileWebShellViewProps
} from '../../../modules/orca-mobile-web-shell/src/index'
import { useHostClient } from '../../transport/connection/host-client-hooks'
import { createBridgeDiagnosticReporter } from '../diagnostics/bridge-diagnostic-log'
import { bridgeDiagnosticLine } from '../diagnostics/shell-bridge-log-lines'
import { recordShellLifecycleLine } from '../diagnostics/shell-lifecycle-line-recorder'
import type { BridgeColorScheme, BridgeUiLocale } from '../bridge/protocol/bridge-envelope'
import type { BridgeInitRoute } from '../bridge/protocol/bridge-init-route'
import type { BridgeClearableRouteParam } from '../bridge/page-lifecycle/bridge-route-update'
import type { BridgeSafeAreaInsets } from '../bridge/page-geometry/bridge-safe-area-insets'
import type { BridgeFoldDivision } from '../bridge/page-geometry/bridge-fold-division'
import type { BridgeHapticsKind } from '../bridge/native-capabilities/bridge-haptics-notify'
import { sharedAgentBridgeRoutes } from '../../bots/shared-agents/shared-agent-call-routing'
import { phoneSharedAgents } from '../../bots/shared-agents/phone-shared-agents'
import { createBridgeHost } from '../host-bridge/bridge-host'
import { latestBridgeCallbacks } from './bridge-latest-callbacks'
import { usePageAppPresence } from './use-page-app-presence'
import { useShellChatDismissZone } from './use-shell-chat-dismiss-zone'
import type { BridgeHost, BridgeNavigateBackOutcome } from '../host-bridge/bridge-host-contract'
import type { BridgeSessionBack } from '../host-bridge/bridge-host-back'
import type { BridgeNativeVerb } from '../bridge/native-capabilities/bridge-native-verbs'
import type { BridgeErrorCapture } from '../bridge/protocol/bridge-error-capture'
import type { PageFaultStacks } from '../bridge/protocol/bridge-page-fault-stacks'
import type { MobileWebShellSessionState } from '../session/mobile-web-shell-session-contract'
import type { PageHostSnapshot } from '../host-gates/use-page-host-snapshot'
import type { PageStorageForInit } from '../page-storage/page-storage-keys'
import { createPageFramesWithoutHost } from './page-frames-without-host'
import { recomputeOn } from '../../hooks/recompute-on'

class BridgeViewGoneError extends Error {
  constructor() {
    super('the shell view for this session is not mounted')
    this.name = 'BridgeViewGoneError'
  }
}

// Stamp both refs with their session: React attaches replacement refs before retired cleanup, which must not post teardown frames into the new page.
type MountedHost = { sessionId: string; host: BridgeHost }
type EstablishedBack = { sessionId: string; back: BridgeSessionBack }

type MobileWebShellBridgeMessageEvent = {
  readonly nativeEvent: MobileWebShellBridgeMessagePayload
}

type MobileWebShellBridgeView = {
  // Keep bridgeEnabled tied to ready, not client arrival: toggling it reloads native. Without a client, let the page retry ready until a host can answer.
  readonly bridgeEnabled: boolean
  readonly viewRef: (handle: OrcaMobileWebShellViewHandle | null) => void
  /** Spread onto the native view: page frames in, and on iOS the chat dismiss zone. */
  readonly viewProps: Partial<OrcaMobileWebShellViewProps> & {
    readonly onBridgeMessage: (event: MobileWebShellBridgeMessageEvent) => void
  }
  readonly onDocPreviewRequest: MobileDocPreviewRequestHandler
  /**
   * Hands the mounted host a rewritten route for the screen it is already serving. Dropped when
   * there is no host yet; the route the host is built from carries it instead.
   */
  readonly publishStorage: () => void
  readonly publishRoute: (route: BridgeInitRoute) => void
  readonly publishSafeAreaInsets: (insets: BridgeSafeAreaInsets) => void
  readonly publishKeyboardInset: (height: number) => void
  /** Hands the mounted host a moved fold; dropped with no host, as the insets are. */
  readonly publishFoldDivision: (division: BridgeFoldDivision | null) => void
  /** Tells the mounted host the key rail shows or hides; dropped with no host. */
  readonly publishTerminalKeyRail: (keys: BridgeTerminalKeyRail) => void
  /** Hands the page one rail press. False with no host, or a page not granted the rail. */
  readonly sendTerminalKey: (key: BridgeTerminalKeyId, inputOwner?: string) => boolean
  /**
   * Hands the mounted host one Back press. False when there is no host, or when the document it
   * serves never said it takes one — the caller then leaves the key to the navigator.
   */
  readonly sendBack: () => boolean
  /** Hands the mounted host one "Open Orca" connector return link. False with no host or an older page. */
  readonly sendConnectorReturn: (link: ConnectorLinkDeepLink) => boolean
}

export type MobileWebShellBridgeArgs = {
  hostId: string
  session: MobileWebShellSessionState
  // Handshake belongs to the reducer’s session; client replacement rebuilds the host under the same document without a new ready.
  sessionEstablished: boolean
  route: BridgeInitRoute
  safeAreaInsets: BridgeSafeAreaInsets
  keyboardInset: number
  /** What the first `init` of a new host carries; later moves go through `publishFoldDivision`. */
  pageGeometry?: BridgePageGeometry
  foldDivision: BridgeFoldDivision | null
  /** What the first `init` of a new host carries; later moves go through `publishTerminalKeyRail`. */
  terminalKeyRail: BridgeTerminalKeyRail
  colorScheme: BridgeColorScheme
  fontScale: number
  uiLocale: BridgeUiLocale
  /** The route patterns the page keeps for itself; everything else comes back as `navigate`. */
  pageRoutes: readonly string[]
  pageRouteGrants: readonly { pathname: string; grants: readonly string[] }[]
  // Effective session grants include the served-route union when this page owns the host area.
  routeGrants: readonly string[]
  ownsHostArea?: boolean
  /** The status this connection's verdict proved for the shown document; null holds desktop-bound frames. */
  hostStatus?: HostStatusReply | null
  onNavigate: (href: string, replace: boolean) => void
  onExternalLink: (url: string) => void
  onHaptic: (kind: BridgeHapticsKind) => void
  serveNativeVerb: (verb: BridgeNativeVerb, params: unknown) => Promise<unknown>
  onNavigateBack: () => BridgeNavigateBackOutcome
  // Wait for host profile and storage before building the host, or its first init would mount a page against missing identity/preferences.
  snapshot: PageHostSnapshot | null
  readStorage: () => PageStorageForInit
  onStorageWrite: (key: string, value: string | null) => void
  onPageFault: (error: BridgeErrorCapture, stacks: PageFaultStacks) => void
  onPageReady: () => void
  onPagePainted: () => void
  // Document resets explicitly publish false so retired pages cannot retain Back.
  onPageBackClaim: (claimed: boolean) => void
  onPageLocation: (href: string, trail?: string[]) => void
  onPageSwapSafe: (safe: boolean, round: number) => void
  /** The page shows a terminal with its key row, or stopped; false again on each new document. */
  onTerminalKeyRailClaim: (
    claimed: boolean,
    inputOwner?: string,
    toolbar?: BridgeTerminalToolbar
  ) => void
  onConnectorReturnClaim?: (sources: readonly ConnectorLinkSource[], reassert: boolean) => void
  /** The page applied a one-shot route param and asks for it to be erased. */
  onRouteParamClear: (param: BridgeClearableRouteParam, value: string) => void
  onRouteRefused: (issue: string) => void
  onBinaryFramesDropped: (total: number) => void
}

// Use reducer-owned session ids for the bridge; remount ids let native origin checks reject retired-document frames.
export function useMobileWebShellBridge(args: MobileWebShellBridgeArgs): MobileWebShellBridgeView {
  const { client, clientId } = useHostClient(args.hostId)
  const ready = args.session.kind === 'ready' ? args.session : null
  const sessionId = ready?.sessionId ?? null
  const buildId = ready?.buildId ?? null
  const hostRef = useRef<MountedHost | null>(null)
  // Preserve Back across same-document client rebuilds, stamped by session so the next document cannot inherit it.
  const establishedBackRef = useRef<EstablishedBack | null>(null)
  // Hold fresh props in a ref so renders cannot rebuild the host and settle pending work; paneKey updates publish init without remounting.
  const argsRef = useRef(args)
  // Read identity lazily without rebuilding a live host just to refresh a string.
  const clientIdRef = useRef(clientId)
  const clientRef = useRef(client)
  const {
    mounted: mountedView,
    viewRef,
    onDocPreviewRequest
  } = useShellBridgeView(sessionId, args.hostStatus ? client : null)
  const [framesWithoutHost] = useState(createPageFramesWithoutHost)
  const { hold: holdDismissZone, viewProps: dismissProps } = useShellChatDismissZone(sessionId)
  // Update refs on every commit before host construction; native frames may arrive before passive effects.
  useLayoutEffect(() => {
    argsRef.current = args
    clientIdRef.current = clientId
    clientRef.current = client
  })
  const snapshot = args.snapshot

  // A computer's page opening is when its shared agents (and this phone's keys to them) are followed.
  useEffect(() => {
    if (client !== null) {
      void phoneSharedAgents().syncComputer(args.hostId, client)
    }
  }, [client, args.hostId])

  // Replace the host on commit so same-session native frames cannot reach a retired client in the passive-effect gap.
  useLayoutEffect(() => {
    if (client === null || sessionId === null || buildId === null || snapshot === null) {
      return
    }
    const latest = argsRef.current
    // Read callbacks from the current committed ref; captured render closures would outlive their screen state.
    const host = createBridgeHost({
      ...sharedAgentBridgeRoutes(client, latest.hostId),
      buildId,
      sessionId,
      route: latest.route,
      safeAreaInsets: latest.safeAreaInsets,
      keyboardInset: latest.keyboardInset,
      pageGeometry: latest.pageGeometry,
      foldDivision: latest.foldDivision,
      terminalKeyRail: latest.terminalKeyRail,
      colorScheme: latest.colorScheme,
      fontScale: latest.fontScale,
      uiLocale: latest.uiLocale,
      pageRoutes: latest.pageRoutes,
      pageRouteGrants: latest.pageRouteGrants.map(({ pathname, grants }) => ({
        pathname,
        grants: availableNativeGrants(grants)
      })),
      routeGrants: availableNativeGrants(latest.routeGrants),
      ownsHostArea: latest.ownsHostArea === true,
      readHostStatus: () => argsRef.current.hostStatus ?? null,
      sessionEstablished: latest.sessionEstablished,
      ...(establishedBackRef.current?.sessionId === sessionId
        ? { sessionBack: establishedBackRef.current.back }
        : {}),
      host: snapshot.host,
      readClientIdentity: () => clientIdRef.current,
      post: (json) => {
        const mounted = mountedView.current
        return mounted === null || mounted.sessionId !== sessionId
          ? Promise.reject(new BridgeViewGoneError())
          : mounted.handle.postBridgeMessage(json)
      },
      onDiagnostic: createBridgeDiagnosticReporter((diagnostic) => {
        const line = bridgeDiagnosticLine(diagnostic)
        if (line !== null) {
          recordShellLifecycleLine(latest.hostId, line)
        }
      }),
      ...latestBridgeCallbacks(argsRef),
      onChatDismissZone: holdDismissZone && ((zone) => holdDismissZone(sessionId, zone)),
      serveNativeVerb: async (verb, params) => {
        if (verb !== BRIDGE_DOC_PREVIEW_VERB) {
          return argsRef.current.serveNativeVerb(verb, params)
        }
        const mounted = mountedView.current
        return mounted?.sessionId === sessionId
          ? (mounted.preview?.serve(params, argsRef.current.hostStatus ? client : null) ?? {
              preview: null
            })
          : { preview: null }
      }
    })
    hostRef.current = { sessionId, host }
    // Reset host-owned drop totals on rebuild so a new lower count cannot look like frames being recovered.
    latest.onBinaryFramesDropped(0)
    framesWithoutHost.replayReady(sessionId, host)
    return () => {
      // Capture Back before disposal so the next host for this document inherits it.
      establishedBackRef.current = { sessionId, back: host.readSessionBack() }
      hostRef.current = null
      host.dispose()
    }
  }, [buildId, client, framesWithoutHost, holdDismissZone, mountedView, sessionId, snapshot])

  useEffect(() => {
    const mounted = hostRef.current
    if (mounted !== null && mounted.sessionId === sessionId && args.pageGeometry !== undefined) {
      mounted.host.publishPageGeometry(args.pageGeometry)
    }
  }, [buildId, client, sessionId, snapshot, args.pageGeometry])

  // A rebuilt host already starts from the latest scheme, text size, language and verdict; each publish re-sends init only when its value changed under a live page.
  const { colorScheme, fontScale, uiLocale } = args
  const verdictOpen = args.hostStatus != null
  useEffect(() => {
    const mounted = hostRef.current
    if (mounted !== null && mounted.sessionId === sessionId) {
      mounted.host.publishColorScheme(colorScheme)
      mounted.host.publishFontScale(fontScale)
      mounted.host.publishUiLocale(uiLocale)
      mounted.host.publishHostStatus()
    }
  }, [colorScheme, fontScale, uiLocale, verdictOpen, sessionId])

  // Fenced on the session like Back, so a host left from a past session hears nothing.
  usePageAppPresence(args.hostId, (frame) => {
    const mounted = hostRef.current
    if (mounted?.sessionId === sessionId) {
      mounted.host.sendAppFrame(frame)
    }
  })

  // Fenced on the session the same way inbound frames are: a host left over from a session this
  // render has moved past must not be handed this one's route.
  //
  // Keyed on everything the host is built from, not on the session alone: a caller that holds a
  // route the host was not there to take retries when this identity changes, and the host's own
  // effect is a layout effect, so by the time a passive effect sees the new identity the host
  // behind it exists.
  const hostPublishers = useMemo(
    () =>
      recomputeOn([buildId, client, snapshot], () => {
        const current = () =>
          hostRef.current !== null && hostRef.current.sessionId === sessionId
            ? hostRef.current.host
            : null
        return {
          publishStorage: () => current()?.publishStorage(),
          publishRoute: (route: BridgeInitRoute) => current()?.publishRoute(route),
          publishSafeAreaInsets: (insets: BridgeSafeAreaInsets) =>
            current()?.publishSafeAreaInsets(insets),
          publishKeyboardInset: (height: number) => current()?.publishKeyboardInset(height),
          publishFoldDivision: (division: BridgeFoldDivision | null) =>
            current()?.publishFoldDivision(division),
          publishTerminalKeyRail: (keys: BridgeTerminalKeyRail) =>
            current()?.publishTerminalKeyRail(keys),
          sendTerminalKey: (key: BridgeTerminalKeyId, inputOwner?: string) =>
            current()?.sendTerminalKey(key, inputOwner) ?? false,
          sendConnectorReturn: (link: ConnectorLinkDeepLink) =>
            current()?.sendConnectorReturn(link) ?? false
        }
      }),
    [buildId, client, sessionId, snapshot]
  )

  const onBridgeMessage = useCallback(
    (event: MobileWebShellBridgeMessageEvent) => {
      const mounted = hostRef.current
      if (mounted === null || mounted.sessionId !== sessionId) {
        if (sessionId !== null) {
          const storageWriteId = framesWithoutHost.receive(
            sessionId,
            event.nativeEvent.json,
            mounted === null
              ? {
                  hostId: argsRef.current.hostId,
                  clientReady: clientRef.current !== null,
                  snapshotReady: argsRef.current.snapshot !== null
                }
              : null
          )
          const previous = establishedBackRef.current
          if (storageWriteId !== undefined && previous?.sessionId === sessionId) {
            previous.back = { ...previous.back, storageWriteId }
          }
        }
        return
      }
      mounted.host.receive(event.nativeEvent.json)
    },
    [framesWithoutHost, sessionId]
  )

  return {
    bridgeEnabled: ready !== null,
    viewRef,
    viewProps: { ...dismissProps, onBridgeMessage },
    onDocPreviewRequest,
    ...hostPublishers,
    // Fenced on the session the way inbound frames are, and answering false rather than throwing
    // when there is no host: the caller is a hardware key handler, and a press it cannot forward
    // is one the navigator has to be left to answer.
    sendBack: useCallback(() => {
      const mounted = hostRef.current
      return mounted !== null && mounted.sessionId === sessionId && mounted.host.sendBack()
    }, [sessionId])
  }
}
