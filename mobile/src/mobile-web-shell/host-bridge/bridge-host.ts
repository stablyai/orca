import type { ConnectionState } from '../../transport/connection/connection-state'
import { BridgePageReaders } from './bridge-page-readers'

import { BridgeCapExceededError } from './bridge-host-errors'
import { createNativeVerbServer } from '../native-capabilities/bridge-host-native-verbs'
import { BridgeHostRequests } from './bridge-host-requests'
import { BridgeHostSubscriptions } from '../host-streams/bridge-host-subscriptions'
import { createBridgeHostStreamFrames } from '../host-streams/bridge-host-stream-frames'
import { BRIDGE_PROTOCOL_VERSION, bridgeShellGrants } from '../bridge/protocol/bridge-frame-fields'
import {
  readBridgeClientMessage,
  type BridgeClientMessage
} from '../bridge/protocol/bridge-envelope'
import { BridgePageRouteGrantsSchema } from '../bridge/protocol/bridge-page-route-grants'
import type { BridgeInitRoute } from '../bridge/protocol/bridge-init-route'
import { createBridgeInitFrame } from '../bridge/protocol/bridge-init-frame'
import { createBridgeHostReplySender } from './bridge-host-reply-sender'
import { createBridgeHostFrames } from './bridge-host-frames'
import { createBridgeHostBack } from './bridge-host-back'
import { createBridgeHostConnectorReturn } from './bridge-host-connector-return'
import { createBridgeHostTerminalKeyRail } from './bridge-host-terminal-key-rail'
import { createBridgeNotifyForwarder } from '../host-streams/bridge-host-notify'
import { createBridgeHostRoute } from './bridge-host-route'
import { createBridgeVerdictHold, isDesktopBound } from './bridge-host-verdict-hold'
import type { BridgeHost, BridgeHostOptions } from './bridge-host-contract'

// Bind the host structurally to one RPC client; the protocol lets pages name no other host. Native origin checks reject expired sessions, and init caps are enforced here.
export function createBridgeHost(options: BridgeHostOptions): BridgeHost {
  const { client, buildId, sessionId, pageRoutes, host, readHostStatus, bypassesVerdict } = options
  const granted: readonly string[] = [...bridgeShellGrants(options), ...options.routeGrants]
  // Validate manifest pairs like the route: a pair refused by the page would invalidate the entire init.
  const parsedRouteGrants =
    options.pageRouteGrants === undefined
      ? null
      : BridgePageRouteGrantsSchema.safeParse(options.pageRouteGrants)
  const routeGrantsIssue =
    parsedRouteGrants !== null && !parsedRouteGrants.success
      ? (parsedRouteGrants.error.issues[0]?.message ?? 'unknown')
      : null
  const routes = createBridgeHostRoute({
    opened: options.route,
    refused: routeGrantsIssue !== null,
    sendInit,
    onRefused: (issue) => options.onDiagnostic?.({ kind: 'route-update-refused', issue }),
    ...(options.safeAreaInsets === undefined ? {} : { safeAreaInsets: options.safeAreaInsets }),
    ...(options.keyboardInset === undefined ? {} : { keyboardInset: options.keyboardInset }),
    ...(options.pageGeometry === undefined ? {} : { pageGeometry: options.pageGeometry }),
    ...(options.foldDivision === undefined ? {} : { foldDivision: options.foldDivision }),
    ...(options.terminalKeyRail === undefined ? {} : { terminalKeyRail: options.terminalKeyRail }),
    ...(options.colorScheme === undefined ? {} : { colorScheme: options.colorScheme }),
    ...(options.fontScale === undefined ? {} : { fontScale: options.fontScale }),
    ...(options.uiLocale === undefined ? {} : { uiLocale: options.uiLocale })
  })
  let closed = false
  // Close ends document service until the next ready. Native delivery preserves frame order, so stragglers remain between those markers without an epoch.
  let serving = true
  // serving initially admits the first ready batch, but only an established session holds grants. Inherit establishment when rebuilding beneath a live page.
  let initSent = options.sessionEstablished
  // What the page's init reader accepts, carried across a rebuild because the page does not
  // re-handshake. Null is a page older than `storageKeys`, which gets the legacy keys only.
  const pageReaders = new BridgePageReaders(
    options.sessionBack,
    options.sessionEstablished,
    options.onRouteRefused
  )

  const frames = createBridgeHostFrames({
    post: options.post,
    isOpen: () => !closed && serving,
    onDiagnostic: options.onDiagnostic
  })
  const { postJson, sendJson, send, sendError } = frames

  // Until it settles, a frame refused for this connection may turn out to be bound for another host.
  let bypassesSettled = options.bypassesVerdictSettled === undefined
  const verdict = createBridgeVerdictHold(
    readHostStatus,
    sendError,
    () => client.getState() === 'connected',
    bypassesVerdict,
    () => bypassesSettled
  )
  void options.bypassesVerdictSettled?.then(() => {
    bypassesSettled = true
    if (!closed) {
      verdict.releaseBypassing(dispatch)
    }
  })
  const subscriptions = new BridgeHostSubscriptions({
    hostId: host?.id ?? '',
    client,
    holdReplay: verdict.holdReplay,
    post: sendJson,
    onBinaryFrameDropped: ({ id, bytes, droppedOnStream }) => {
      options.onDiagnostic?.({ kind: 'binary-frame-dropped', id, bytes, dropped: droppedOnStream })
      options.onBinaryFramesDropped?.(subscriptions.droppedBinaryFrames)
    },
    onTerminalBacklog: (report) => {
      options.onDiagnostic?.({ kind: 'terminal-backlog', ...report })
    },
    terminalTimers: options.terminalTimers
  })

  // Use the event’s state; listeners can run before the mirrored getter updates.
  const snapshot = (state?: ConnectionState) => verdict.snapshot(client, state)

  const initJson = (forSession: string, route: BridgeInitRoute, refreshTerminalShortcuts = false) =>
    JSON.stringify(
      createBridgeInitFrame({
        sessionId: forSession,
        buildId,
        connection: snapshot(),
        route,
        ...routes.shown(),
        pageRoutes,
        ...(parsedRouteGrants?.success === true ? { pageRouteGrants: parsedRouteGrants.data } : {}),
        granted,
        ...(host === undefined ? {} : { host }),
        ...(options.readAppFacts === undefined ? {} : { app: options.readAppFacts() }),
        ownsHostArea: options.ownsHostArea === true,
        hostStatus: options.readHostStatus?.() ?? null,
        ...pageReaders.storageForInit(options.readStorage(), refreshTerminalShortcuts),
        refreshTerminalShortcuts
      })
    )

  /**
   * Posts `init`, and answers nothing.
   *
   * Sent every time it is asked for, with the keys read every time it is sent. A page that saw a
   * `state` older than the one it holds recovers by asking again rather than by living with a
   * cache it knows is wrong, and the same is true of its storage: a document that reloads inside
   * one mount — which the fault path produces — would otherwise be primed from before its own
   * writes, and `publishPageStorage` clears the page's cache to match.
   *
   * The frame is built synchronously, because the page refuses every member until `init` lands; a
   * frame whose contents waited on a promise would delay the first render.
   *
   * A refused route sends nothing at all, and a post the view would not take is one diagnostic and
   * no further attempt: nothing here holds a frame, and nothing retries one.
   */
  function sendInit(refreshTerminalShortcuts = false): void {
    const route =
      refreshTerminalShortcuts && !deliverable()
        ? null
        : pageReaders.forInit(routes, options.onRouteParamClear)
    if (route === null) {
      return
    }
    initSent = true
    verdict.noteInit()
    void postJson(initJson(sessionId, route, refreshTerminalShortcuts))
  }

  const sendReply = createBridgeHostReplySender(sendJson, sendError, options.frameOverheadBytes)

  const requests = new BridgeHostRequests({
    client,
    hostId: host?.id ?? options.hostId,
    isIdTaken: (id) => subscriptions.has(id),
    sendReply,
    sendError,
    capExceeded: (message) => new BridgeCapExceededError(message),
    readClientIdentity: () => options.readClientIdentity(),
    serveNative: createNativeVerbServer({
      granted,
      serveVerb: (verb, params) => options.serveNativeVerb(verb, params)
    })
  })

  const streamFrames = createBridgeHostStreamFrames({
    requests,
    subscriptions,
    sendError,
    granted,
    readClientIdentity: () => options.readClientIdentity(),
    report: (diagnostic) => options.onDiagnostic?.(diagnostic)
  })

  // Check the outbound gates before consuming native Back; returning true for an unsent frame would swallow the key.
  const deliverable = (): boolean => !closed && serving && initSent

  const back = createBridgeHostBack({
    send,
    deliverable,
    onClaim: (claimed) => options.onPageBackClaim(claimed),
    ...(options.sessionBack === undefined ? {} : { established: options.sessionBack })
  })
  const connectorReturn = createBridgeHostConnectorReturn({
    send,
    deliverable,
    reads: () => pageReaders.connectorReturnFrames,
    onClaim: (sources, reassert) => options.onConnectorReturnClaim?.(sources, reassert),
    established: options.sessionBack?.connectorReturnSources
  })

  const terminalKeyRail = createBridgeHostTerminalKeyRail({
    send,
    deliverable,
    onClaim: options.onTerminalKeyRailClaim,
    established: options.sessionBack?.terminalKeyRailClaim
  })
  const forwardNotify = createBridgeNotifyForwarder({
    options,
    granted,
    initSent: () => initSent,
    route: () => routes.current(),
    onBackClaim: back.readClaim,
    onTerminalKeyRailClaim: terminalKeyRail.readClaim,
    onConnectorReturnClaim: connectorReturn.readClaim
  })

  function settleAll(notify: boolean): void {
    requests.closeAll(notify)
    subscriptions.closeAll(notify ? 'closed' : null)
    verdict.settle(notify)
  }

  function dispose(): void {
    if (closed) {
      return
    }
    settleAll(true)
    closed = true
    unsubscribeState()
    unsubscribeConnectionPath()
  }

  function dispatch(message: BridgeClientMessage): void {
    // Every ready claims the view, whether a new document or a repeated ask.
    if (message.type === 'ready') {
      serving = true
      pageReaders.ready(message)
      back.readReady()
      connectorReturn.readReady()
      // Dropped like the Back claim: a page still showing a terminal claims again on this `init`.
      terminalKeyRail.readClaim(false)
      options.onChatDismissZone?.(null)
      // Every time it is asked, not once: the page re-asks on a backoff, and each ask is answered
      // with the route the shell holds now. That is the whole repair path for a frame that never
      // arrived — nothing here waits on one, and nothing retries one.
      sendInit()
      options.onPageReady()
      return
    }
    if (!serving) {
      options.onDiagnostic?.({ kind: 'frame-after-close' })
      return
    }
    // A session with no handshake has no grants/caps; refuse requests and streams too. Inherited handshake state keeps client-rebuilt hosts serving live pages.
    if (
      isDesktopBound(message) &&
      (!initSent || !pageReaders.acceptsPeer(routes.current() ?? options.route))
    ) {
      options.onDiagnostic?.({ kind: 'notify-refused', name: message.method, why: 'before-ready' })
      sendError(message.id, new BridgeCapExceededError('before-ready'))
      return
    }
    if (!verdict.admit(message)) {
      return
    }
    switch (message.type) {
      case 'request':
        requests.open(message)
        return
      case 'subscribe':
        streamFrames.open(message)
        return
      case 'cancel': {
        if (message.target === 'subscription') {
          streamFrames.cancel(message.id)
          return
        }
        requests.cancel(message.id)
        return
      }
      case 'ack':
        streamFrames.ack(message.id, message.seq)
        return
      case 'notify':
        pageReaders.noteStorageWrite(message)
        forwardNotify(message)
        return
      case 'close':
        // Close is not host disposal; the next document sends ready over this same view.
        settleAll(false)
        serving = false
        back.drop()
        connectorReturn.drop()
        terminalKeyRail.readClaim(false)
        options.onChatDismissZone?.(null)
        return
    }
  }

  const unsubscribeState = client.onStateChange((state) => {
    if (state !== 'connected') {
      verdict.connectionLost()
    }
    if (deliverable()) {
      send({ v: BRIDGE_PROTOCOL_VERSION, type: 'state', connection: snapshot(state) })
    }
  })
  // A relay dial can start or fail without a state change; the page labels the dial from these.
  const unsubscribeConnectionPath =
    client.onConnectionPathChange?.(() => {
      if (pageReaders.connectionPathFrames && deliverable()) {
        send({ v: BRIDGE_PROTOCOL_VERSION, type: 'connectionPath', connection: snapshot() })
      }
    }) ?? (() => {})

  if (routes.current() === null) {
    // Report invalid routes at construction so recovery does not depend on a blank page producing a frame.
    const issue = routeGrantsIssue ? `pageRouteGrants: ${routeGrantsIssue}` : routes.openIssue()
    options.onDiagnostic?.({ kind: 'route-refused', issue })
    options.onRouteRefused(issue)
  }

  return {
    receive(json: string): void {
      if (closed) {
        options.onDiagnostic?.({ kind: 'frame-after-dispose' })
        return
      }
      const read = readBridgeClientMessage(json)
      if (!read.ok) {
        options.onDiagnostic?.({ kind: 'refused', refusal: read.refusal })
        return
      }
      dispatch(read.message)
    },
    publishRoute: (next) => {
      const route = initSent ? pageReaders.forPage(next, options.onRouteParamClear) : next
      if (!initSent || pageReaders.accepts(route)) {
        routes.publish(route, serving && initSent)
      }
    },
    publishSafeAreaInsets: (next) => routes.publishSafeAreaInsets(next, deliverable()),
    publishKeyboardInset: (next, motionMs, move) =>
      routes.publishKeyboardInset(next, { motionMs, move }, deliverable()),
    publishStorage: () => sendInit(true),
    initFor: (nextSessionId, route) => (deliverable() ? initJson(nextSessionId, route) : null),
    publishAppFacts: () => {
      if (deliverable()) {
        sendInit()
      }
    },
    publishHostStatus: () => verdict.publish(() => deliverable() && sendInit(), dispatch),
    publishPageGeometry: (next) => routes.publishPageGeometry(next, deliverable()),
    publishFoldDivision: (next) => routes.publishFoldDivision(next, deliverable()),
    publishTerminalKeyRail: (next) => routes.publishTerminalKeyRail(next, deliverable()),
    sendTerminalKey: terminalKeyRail.send,
    publishColorScheme: (next) => routes.publishColorScheme(next, deliverable()),
    publishFontScale: (next) => routes.publishFontScale(next, deliverable()),
    publishUiLocale: (next) => routes.publishUiLocale(next, deliverable()),
    sendAppFrame: (frame) => {
      if (pageReaders.reads(frame.type) && deliverable()) {
        send({ v: BRIDGE_PROTOCOL_VERSION, ...frame })
      }
    },
    sendConnectorReturn: connectorReturn.send,
    sendBack: back.send,
    readSessionBack: () => ({
      ...back.read(),
      ...pageReaders.retained(),
      ...connectorReturn.retained(),
      ...terminalKeyRail.retained()
    }),
    dispose
  }
}
