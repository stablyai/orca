// The window's environment calls and streams on a view of a teammate's workspace
// (`teammate-view:<person key>`), answered in-process as that teammate's device would be over its
// socket: each stream is a connection of its own, its terminal bytes routed both ways as the RPC
// server routes a socket's.
import { randomUUID } from 'node:crypto'
import { BrowserWindow, type IpcMainInvokeEvent } from 'electron'
import type { RuntimeRpcResponse } from '../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { RuntimeStatus } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES } from '../../../../shared/remote-runtime/protocol/electron-remote-runtime-client-capabilities'
import { remoteRuntimeClientCapabilities } from '../../../../shared/remote-runtime/remote-runtime-client-capabilities'
import { isEndResult } from '../../../../shared/remote-runtime/control/remote-runtime-shared-control-protocol'
import type { PersonWorkspaceKey } from '../../../../shared/workspace/identity/person-workspace-key'
import { teammateViewKeyOf } from '../../../../shared/workspace/identity/teammate-view-owner-name'
import {
  homeAnswerToView,
  isTeammateViewSelector,
  teammateViewCaller,
  viewParamsToHome,
  type TeammateViewCaller
} from '../../../bots/team-share/teammate-view-caller'
import { teammateViewWindowMode } from '../../../bots/team-share/teammate-rules'
import type { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import type { RpcResponse } from '../../../runtime/rpc/core'
import type { RpcDispatcher } from '../../../runtime/rpc/dispatcher'
import type { RpcDispatchStreamingOptions } from '../../../runtime/rpc/dispatch/dispatcher-stream-options'
import { mapRuntimeError } from '../../../runtime/rpc/responses/rpc-response'
import { DESKTOP_RPC_CALLER } from '../../../runtime/rpc/callers/rpc-caller-identity'
import { DESKTOP_RENDERER_RUNTIME_CLIENT_CAPABILITIES } from '../../runtime-client/desktop-renderer-runtime-capabilities'
import { viewCallParamsToHome } from './teammate-view-call-fingerprint'
import { RuntimeBinaryMessageRouter } from '../../../runtime/rpc/server/runtime-binary-message-router'
import { fingerprintAuthenticatedPairingCredential } from '../../../runtime/rpc/server/pairing/device-principal'
import { onTeamSharingSwitched } from '../../../bots/team-share/team-sharing-switch'

export type TeammateViewHost = {
  runtime: Pick<
    OrcaRuntimeService,
    | 'bots'
    | 'getRuntimeId'
    | 'onBotsWritten'
    | 'cleanupSubscriptionsForConnection'
    | 'forgetClientNavigationState'
  >
  dispatcher: Pick<RpcDispatcher, 'dispatch' | 'dispatchStreamingObjects'>
}

type OpenStream = { key: PersonWorkspaceKey; deviceId: string; end: () => void }
type TeammateViewRetentionListener = (isActive: (selector: string) => boolean) => void

let host: TeammateViewHost | null = null
let stopWatchingShares = (): void => {}
const openStreams = new Set<OpenStream>()
const retentionListeners = new Set<TeammateViewRetentionListener>()

/** Notified when the host resets or shares change, so view-scoped links tear down with them. */
export function onTeammateViewRetentionChange(listener: TeammateViewRetentionListener): () => void {
  retentionListeners.add(listener)
  return () => {
    retentionListeners.delete(listener)
  }
}

/** Set once by the window's runtime handlers; `orca serve` has no window and none. */
export function setTeammateViewHost(next: TeammateViewHost | null): void {
  stopWatchingShares()
  for (const stream of openStreams) {
    stream.end()
  }
  for (const listener of retentionListeners) {
    listener(() => false)
  }
  host = next
  if (!next) {
    stopWatchingShares = () => {}
    return
  }
  // A share that ends or is declined ends its views' streams, as its devices' sockets end; sharing
  // turned off ends them all.
  const stopBots = next.runtime.onBotsWritten(() => endViewsWithoutShare(next))
  const stopSwitch = onTeamSharingSwitched(() => endViewsWithoutShare(next))
  stopWatchingShares = () => {
    stopBots()
    stopSwitch()
  }
}

function endViewsWithoutShare(current: TeammateViewHost): void {
  const bots = current.runtime.bots.list()
  for (const stream of openStreams) {
    if (!teammateViewCaller(stream.key, bots)) {
      stream.end()
      current.runtime.forgetClientNavigationState(stream.deviceId)
    }
  }
  const isActive = (selector: string): boolean => {
    const key = teammateViewKeyOf(selector)
    return Boolean(key && teammateViewCaller(key, bots))
  }
  for (const listener of retentionListeners) {
    listener(isActive)
  }
}

/** Whether an invoke came from a window's own document: no guest view, no subframe, no destroyed frame. */
export function isHostWindowDocument(
  event: Pick<IpcMainInvokeEvent, 'sender' | 'senderFrame'>
): boolean {
  return (
    !event.sender.isDestroyed() &&
    event.senderFrame !== null &&
    event.senderFrame === event.sender.mainFrame &&
    event.sender.getType() === 'window' &&
    BrowserWindow.fromWebContents(event.sender)?.webContents === event.sender
  )
}

type ViewCall = { key: PersonWorkspaceKey; caller: TeammateViewCaller; current: TeammateViewHost }

function resolveView(selector: string, fromWindow: boolean): ViewCall | null {
  const key = teammateViewKeyOf(selector)
  const current = host
  const caller = key && current ? teammateViewCaller(key, current.runtime.bots.list()) : null
  return key && current && caller && fromWindow ? { key, caller, current } : null
}

/** Whether this computer answers the view itself: its own share ends it, never a removed server. */
export function answersTeammateViewHere(selector: string): boolean {
  // A view bound to a paired server is that server's, even while its agent is also shared here.
  return isTeammateViewSelector(selector) && resolveView(selector, true) !== null
}

/** Refused as a call naming an unknown person is today. */
export function refusal(id: string): RuntimeRpcResponse<unknown> {
  return mapRuntimeError(
    id,
    { runtimeId: host?.runtime.getRuntimeId() ?? '' },
    new Error('unknown_tab_list_person')
  )
}

/** As the window's own runtime calls are made, for this computer's own facts. */
function windowOptions(connectionId: string): RpcDispatchStreamingOptions {
  return {
    clientId: 'desktop-renderer',
    caller: DESKTOP_RPC_CALLER,
    clientKind: 'runtime',
    connectionId,
    clientCapabilities: DESKTOP_RENDERER_RUNTIME_CLIENT_CAPABILITIES
  }
}

function callOptions(
  view: ViewCall,
  method: string,
  connectionId: string,
  extraCapabilities: readonly string[] = []
): RpcDispatchStreamingOptions {
  return teammateViewWindowMode(method) === 'own-fact'
    ? windowOptions(connectionId)
    : deviceOptions(view, connectionId, extraCapabilities)
}

function deviceOptions(
  { caller }: ViewCall,
  connectionId: string,
  extraCapabilities: readonly string[] = []
): RpcDispatchStreamingOptions {
  return {
    authenticatedCallerFingerprint: fingerprintAuthenticatedPairingCredential(
      `teammate-view:${caller.pairedDeviceId}`
    ),
    clientId: caller.pairedDeviceId,
    pairedDeviceId: caller.pairedDeviceId,
    clientKind: 'runtime',
    callerScope: caller.callerScope,
    clientCapabilities: remoteRuntimeClientCapabilities([
      ...ELECTRON_REMOTE_RUNTIME_CLIENT_CAPABILITIES,
      ...extraCapabilities
    ]),
    connectionId
  }
}

/** An answer as the window keys it; status as a teammate's desktop reads it. */
function toWindow(view: ViewCall, method: string, response: RpcResponse): RpcResponse {
  if (!response.ok) {
    return response
  }
  const result = homeAnswerToView(response.result, view.key)
  // As a paired socket stamps it (`injectDeviceScope`): status.get has no connection context.
  return method === 'status.get' && typeof result === 'object' && result !== null
    ? { ...response, result: { ...result, deviceScope: 'runtime' } }
    : { ...response, result }
}

/** A window's call on a view (`isTeammateViewSelector`). */
export async function answerTeammateViewCall(
  args: { selector: string; method: string; params?: unknown },
  fromWindow: boolean
): Promise<RuntimeRpcResponse<unknown>> {
  const id = `teammate-view:${randomUUID()}`
  const view = resolveView(args.selector, fromWindow)
  if (!view) {
    return refusal(id)
  }
  const response = await view.current.dispatcher.dispatch(
    {
      id,
      authToken: '',
      method: args.method,
      params: viewCallParamsToHome(args.method, args.params, view.key)
    },
    callOptions(view, args.method, view.caller.pairedDeviceId)
  )
  return toWindow(view, args.method, response)
}

/** A view's status, as `status.get` answers its device. */
export async function answerTeammateViewStatus(
  selector: string,
  fromWindow: boolean
): Promise<RuntimeRpcResponse<RuntimeStatus>> {
  const response = await answerTeammateViewCall({ selector, method: 'status.get' }, fromWindow)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: status.get answers a RuntimeStatus.
  return response as RuntimeRpcResponse<RuntimeStatus>
}

/** Where a view's stream sends what it hears: answers as the window keys them, binary, and its end. */
export type TeammateViewStreamSink = {
  response: (response: RpcResponse) => void
  binary: (bytes: Uint8Array<ArrayBufferLike>) => void
  /** Once, when the stream ends for any reason but its own `close`. */
  ended: () => void
}

export type TeammateViewStream = {
  /** Bytes for the stream's binary channel, as a device's socket sends them. */
  sendBinary: (bytes: Uint8Array<ArrayBufferLike>) => boolean
  /** A call on the stream's own connection, as a device sends one on the stream's socket. */
  sendRequest: (method: string, params: unknown) => Promise<RpcResponse>
  close: () => void
}

/** One stream on a view: a connection of its own, as a device's socket is, its terminal and raw
 *  bytes routed both ways. Null when the view is refused. */
export function openTeammateViewStream(
  selector: string,
  fromWindow: boolean,
  request: { id: string; method: string; params?: unknown; clientCapabilities?: readonly string[] },
  sink: TeammateViewStreamSink
): TeammateViewStream | null {
  const view = resolveView(selector, fromWindow)
  if (!view) {
    return null
  }
  // Its own connection, as a stream on its own binary channel is: its cleanups end it alone.
  const connectionId = `${view.caller.pairedDeviceId}#${request.id}`
  const options = callOptions(view, request.method, connectionId, request.clientCapabilities)
  const router = new RuntimeBinaryMessageRouter()
  const controller = new AbortController()
  let closed = false
  const release = (): void => {
    if (closed) {
      return
    }
    closed = true
    controller.abort()
    openStreams.delete(stream)
    view.current.runtime.cleanupSubscriptionsForConnection(connectionId)
    router.deleteConnection(connectionId)
  }
  const end = (): void => {
    const wasOpen = !closed
    release()
    if (wasOpen) {
      sink.ended()
    }
  }
  const stream: OpenStream = { key: view.key, deviceId: view.caller.pairedDeviceId, end }
  openStreams.add(stream)
  if (teammateViewWindowMode(request.method) === 'quiet-stream') {
    // Open and quiet, as a stream with nothing to say: no refusal for its owner to retry.
    return {
      sendBinary: () => false,
      sendRequest: () => Promise.reject(new Error('unknown_tab_list_person')),
      close: release
    }
  }
  // Streaming outlives setup; an end, an error, its close, or the share ends it.
  void view.current.dispatcher.dispatchStreamingObjects(
    {
      id: request.id,
      authToken: '',
      method: request.method,
      params: viewParamsToHome(request.params, view.key)
    },
    (response) => {
      if (closed) {
        return
      }
      sink.response(toWindow(view, request.method, response))
      if (!response.ok || !response.streaming || endsStream(response.result)) {
        end()
      }
    },
    {
      ...options,
      signal: controller.signal,
      sendBinary: (bytes) => {
        if (closed) {
          return false
        }
        sink.binary(bytes)
        return true
      },
      registerBinaryStreamHandler: (streamId, handler) =>
        router.registerTerminalStream(connectionId, streamId, handler),
      registerBinaryMessageHandler: (handler) => router.registerRawMessage(connectionId, handler)
    }
  )
  return {
    sendBinary: (bytes) => {
      if (closed) {
        return false
      }
      router.dispatch(connectionId, bytes)
      return true
    },
    sendRequest: async (method, params) =>
      toWindow(
        view,
        method,
        await view.current.dispatcher.dispatch(
          {
            id: `teammate-view:${randomUUID()}`,
            authToken: '',
            method,
            params: viewCallParamsToHome(method, params, view.key)
          },
          options
        )
      ),
    close: release
  }
}

/** The stream's own end; a multiplex's end of one of its terminals (`streamId`) leaves it open. */
function endsStream(result: unknown): boolean {
  return (
    isEndResult(result) && !(typeof result === 'object' && result !== null && 'streamId' in result)
  )
}
