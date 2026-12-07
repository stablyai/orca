import {
  decodeBrowserScreencastFrame,
  type BrowserScreencastFrame
} from '../../browser/screencast/browser-screencast-protocol'
import type * as req from './rpc-client-stream-request'
import * as terminalSubscription from './rpc-client-terminal-subscription'
import * as ready from '../../../../src/shared/remote-runtime/relay/client/relay-stream-unsubscribe'
import { isStreamingOpenerReply } from './rpc-acceptance-policies'
import * as subShapes from './rpc-subscription-result-shapes'
import { RpcClientTerminalStreamRouter } from './rpc-client-terminal-stream-router'
import * as sessionTabsStream from './rpc-client-session-tabs-stream'
import type { RpcEnvelopeFields } from './rpc-envelope-fields'
import type { RpcResponse, RpcSuccess } from './rpc-wire-types'
import { translate } from '../../i18n/mobile-i18n'

export class RpcClientStreamRegistry {
  private readonly streams = new Map<string, req.StreamRequest>()
  private readonly terminalRouter = new RpcClientTerminalStreamRouter()
  private activeBrowserRequestId: string | null = null
  private pendingBrowserRequestId: string | null = null

  constructor(private readonly options: req.StreamRegistryOptions) {}

  subscribe(
    method: string,
    params: unknown,
    listener: req.RpcStreamingListener,
    subscribeOptions?: req.RpcStreamSubscribeOptions
  ): () => void {
    const id = this.options.nextId()
    const stream: req.StreamRequest = {
      method,
      params,
      envelope: subscribeOptions?.envelope,
      listener,
      onBinaryFrame: subscribeOptions?.onBinaryFrame,
      holdReplay: subscribeOptions?.holdReplay,
      onSent: subscribeOptions?.onSent
    }
    this.streams.set(id, stream)
    if (method === 'browser.screencast') {
      this.replaceBrowserStream(id)
    }
    if (this.options.getState() === 'connected') {
      if (this.send(id, stream)) {
        stream.sent = true
      } else {
        this.finish(id, stream, {
          type: 'error',
          message: translate(
            'connection.rpcClientStreamRegistry.interrupted',
            'Connection interrupted'
          )
        })
      }
    } else {
      console.log('[net] subscribe queued — waiting for connected', {
        method,
        state: this.options.getState()
      })
    }
    return () => this.dispose(id)
  }

  replayAfterAuthentication(): void {
    for (const [id, stream] of this.streams) {
      if (stream.cancelled) {
        this.remove(id)
        continue
      }
      if (stream.sent) {
        continue
      }
      if (stream.method === 'browser.screencast') {
        this.pendingBrowserRequestId = id
        this.activeBrowserRequestId = null
      }
      this.terminalRouter.reset(id)
      if (!stream.holdReplay?.(() => this.resendHeld(id, stream)) && !this.replay(id, stream)) {
        break
      }
    }
  }

  private resendHeld(id: string, stream: req.StreamRequest): void {
    if (
      this.streams.get(id) === stream &&
      !stream.sent &&
      !stream.cancelled &&
      this.options.getState() === 'connected'
    ) {
      this.replay(id, stream)
    }
  }

  // A failed write means the socket is gone; every stream then waits for the next connection.
  private replay(id: string, stream: req.StreamRequest): boolean {
    stream.sent = this.send(id, stream)
    if (!stream.sent) {
      this.markForReplay()
    }
    return stream.sent
  }

  markForReplay(): void {
    this.activeBrowserRequestId = null
    this.pendingBrowserRequestId = null
    for (const [id, stream] of this.streams) {
      terminalSubscription.stripTerminalSubscribeIntentForReplay(stream, stream.sent === true)
      stream.sent = false
      stream.receivedSnapshot = false
      // The id named a registration on the closed socket; the replay's ready brings the new one.
      stream.subscriptionId = undefined
      this.terminalRouter.reset(id)
    }
  }

  handleResponse(response: RpcResponse): boolean {
    if (isStreamingOpenerReply(response)) {
      this.handleStreamingResponse(response)
      return true
    }
    const stream = this.streams.get(response.id)
    if (response.ok) {
      const result = (response as RpcSuccess).result as Record<string, unknown> | null
      if (stream && subShapes.isStreamEndResult(result)) {
        this.finish(response.id, stream, result)
        return true
      }
      if (stream && result?.type === 'scrollback') {
        stream.listener?.(result)
        return true
      }
    }
    if (!stream) {
      return false
    }
    this.finish(response.id, stream, {
      type: 'error',
      message: response.ok
        ? translate(
            'connection.rpcClientStreamRegistry.endedBeforeReady',
            'Streaming request ended before it was ready.'
          )
        : response.error.message,
      error: response.ok ? undefined : response.error
    })
    return true
  }

  handleBinary(bytes: Uint8Array): void {
    const browserFrame = decodeBrowserScreencastFrame(bytes)
    if (browserFrame) {
      this.handleBrowserFrame(browserFrame)
      return
    }
    this.terminalRouter.handle(bytes)
  }

  updateTerminalViewport(terminal: string, viewport: { cols: number; rows: number }): void {
    terminalSubscription.updateTerminalSubscriptionViewport(
      this.streams.values(),
      terminal,
      viewport
    )
  }

  size(): number {
    return this.streams.size
  }

  private handleStreamingResponse(response: RpcSuccess): void {
    const stream = this.streams.get(response.id)
    if (!stream) {
      return
    }
    const result = response.result
    if (subShapes.isStreamEndResult(result)) {
      this.finish(response.id, stream, result)
      return
    }
    if (sessionTabsStream.recordSnapshot(stream, result) && stream.cancelled) {
      this.dispose(response.id)
      return
    }
    if (subShapes.isStreamingSubscriptionReadyResult(result)) {
      stream.subscriptionId = result.subscriptionId
      if (stream.cancelled) {
        this.sendServerSubscriptionUnsubscribe(stream)
        this.remove(response.id)
        return
      }
      if (stream.method === 'browser.screencast') {
        if (
          this.pendingBrowserRequestId !== response.id &&
          this.activeBrowserRequestId !== response.id
        ) {
          this.sendRpc(
            'browser.screencast.unsubscribe',
            { subscriptionId: result.subscriptionId },
            stream.envelope
          )
          this.remove(response.id)
          return
        }
        this.pendingBrowserRequestId = null
        this.activeBrowserRequestId = response.id
      }
    }
    if (subShapes.isTerminalSubscribedResult(result) && stream.listener) {
      this.terminalRouter.register(response.id, result.streamId, stream.listener)
    }
    if (!stream.cancelled) {
      stream.listener?.(result)
    }
  }

  private dispose(id: string): void {
    const stream = this.streams.get(id)
    if (stream) {
      // A canceled opener may never reply; only its host cleanup route must survive.
      stream.listener = undefined
      stream.onBinaryFrame = undefined
    }
    if (stream && ready.isReadyIdStream(stream.method)) {
      if (stream.method === 'browser.screencast') {
        this.clearBrowserRequest(id)
      }
      this.disposeServerSubscription(id, stream)
      return
    }
    if (stream && sessionTabsStream.holdUnsubscribe(stream)) {
      return
    }
    // An unsent stream has nothing on the desktop, and one held for its owner's verdict must stay silent.
    const unsubscribe = stream?.sent
      ? terminalSubscription.buildRequestStreamUnsubscribe(stream.method, stream.params, id)
      : null
    if (unsubscribe) {
      this.sendRpc(unsubscribe.method, unsubscribe.params, stream?.envelope)
    }
    this.remove(id)
  }

  private replaceBrowserStream(id: string): void {
    if (this.activeBrowserRequestId && this.activeBrowserRequestId !== id) {
      this.dispose(this.activeBrowserRequestId)
    }
    if (this.pendingBrowserRequestId && this.pendingBrowserRequestId !== id) {
      this.dispose(this.pendingBrowserRequestId)
    }
    this.pendingBrowserRequestId = id
    this.activeBrowserRequestId = null
  }

  private disposeServerSubscription(id: string, stream: req.StreamRequest): void {
    stream.cancelled = true
    if (stream.subscriptionId) {
      this.sendServerSubscriptionUnsubscribe(stream)
      this.remove(id)
    } else if (!stream.sent) {
      this.remove(id)
    }
  }

  private sendServerSubscriptionUnsubscribe(stream: req.StreamRequest): void {
    if (!stream.subscriptionId) {
      return
    }
    const unsubscribe = ready.buildReadyStreamUnsubscribe(stream.method, stream.subscriptionId)
    if (unsubscribe) {
      this.sendRpc(unsubscribe.method, unsubscribe.params, stream.envelope)
    }
  }

  // The stream's envelope rides its unsubscribes too: a routing field must reach the same host.
  private sendRpc(method: string, params: unknown, envelope?: RpcEnvelopeFields): boolean {
    return this.options.sendFrame({ id: this.options.nextId(), method, params, envelope })
  }

  private send(id: string, stream: req.StreamRequest): boolean {
    const { method, params, envelope } = stream
    const sent = this.options.sendFrame({ id, method, params, envelope })
    if (sent) {
      stream.onSent?.()
    }
    return sent
  }

  private remove(id: string): void {
    const stream = this.streams.get(id)
    this.streams.delete(id)
    this.clearBrowserRequest(id)
    this.terminalRouter.reset(id)
    if (stream?.method === 'browser.screencast') {
      stream.cancelled = true
    }
  }

  private clearBrowserRequest(id: string): void {
    if (this.activeBrowserRequestId === id) {
      this.activeBrowserRequestId = null
    }
    if (this.pendingBrowserRequestId === id) {
      this.pendingBrowserRequestId = null
    }
  }

  private handleBrowserFrame(frame: BrowserScreencastFrame): void {
    if (!this.activeBrowserRequestId) {
      return
    }
    const stream = this.streams.get(this.activeBrowserRequestId)
    if (!stream || stream.cancelled || stream.method !== 'browser.screencast') {
      return
    }
    stream.onBinaryFrame?.(frame)
  }

  /** Removed first, so neither the listener's dispose nor a replay can name a host-ended stream. */
  private finish(id: string, stream: req.StreamRequest, result: unknown): void {
    const listener = stream.cancelled ? undefined : stream.listener
    this.remove(id)
    listener?.(result)
  }
}
