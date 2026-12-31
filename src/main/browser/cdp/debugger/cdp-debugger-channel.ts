import { WebSocket } from 'ws'
import type { WebContents } from 'electron'
import { acquireElectronDebugger, type ElectronDebuggerLease } from './electron-debugger-lease'
import type { CdpClientResponseWriter } from '../transport/cdp-client-response-writer'
import type { CdpSyntheticSessionRegistry } from '../transport/cdp-synthetic-session-registry'
import { invalidSelectorError } from './cdp-invalid-selector'
import { capPageTextInEvent } from './cdp-page-text-cap'
import { readSettingsEpoch } from './guest-cdp-metrics'
import { sendGuestCdpCommand, viewerOwnsViewport } from './guest-cdp-command'
import {
  isOrcaInterceptedDrag,
  noteClientDragInterception,
  takeClientDragEnd
} from '../input/cross-site-frame-html-drag'
import {
  isOrcaFrameSessionTraffic,
  noteClientFrameSession
} from '../input/guest-frame-input-sessions'
import type { CapturePaintHold } from './guest-paint-hold'
import { noteGuestNetworkCommand } from './guest-network-record-release'
import { isAccessibilityTreeMethod, maskPasswordAxTreeResult } from '../snapshots/password-ax-mask'
import { holdBrowserPinchZoom } from '../../guest-lifecycle/input/browser-pinch-zoom'
import {
  cancelOwnerDescribeProbeWaiters,
  runBoundedNativeDescribeNode,
  syncDescribeProbeBudgetAfterLeaseRelease
} from './cdp-describe-probe-budget'
import { errorMessage } from '#shared/errors/error-message'

type DeviceMetrics = Record<string, unknown> & { touch?: boolean }
export type DevicePresetResult<T> = { result: T; metrics?: DeviceMetrics; identity: number }

// Blink's Network.enable defaults to 100 MiB total / 10 MiB per resource per target; cap unless caller sets its own.
const DEFAULT_CDP_NETWORK_MAX_TOTAL_BUFFER_BYTES = 8 * 1024 * 1024
const DEFAULT_CDP_NETWORK_MAX_RESOURCE_BUFFER_BYTES = 2 * 1024 * 1024

function boundNetworkEnableParams(
  method: string,
  params: Record<string, unknown>
): Record<string, unknown> {
  if (method !== 'Network.enable') {
    return params
  }
  const hasTotal = params.maxTotalBufferSize !== undefined
  const hasResource = params.maxResourceBufferSize !== undefined
  if (hasTotal && hasResource) {
    return params
  }
  const explicitTotal =
    typeof params.maxTotalBufferSize === 'number' ? params.maxTotalBufferSize : undefined
  const explicitResource =
    typeof params.maxResourceBufferSize === 'number' ? params.maxResourceBufferSize : undefined
  return {
    ...params,
    ...(hasTotal
      ? {}
      : {
          maxTotalBufferSize:
            explicitResource !== undefined
              ? Math.max(DEFAULT_CDP_NETWORK_MAX_TOTAL_BUFFER_BYTES, explicitResource)
              : DEFAULT_CDP_NETWORK_MAX_TOTAL_BUFFER_BYTES
        }),
    ...(hasResource
      ? {}
      : {
          maxResourceBufferSize:
            explicitTotal !== undefined
              ? Math.min(DEFAULT_CDP_NETWORK_MAX_RESOURCE_BUFFER_BYTES, explicitTotal)
              : DEFAULT_CDP_NETWORK_MAX_RESOURCE_BUFFER_BYTES
        })
  }
}

export class CdpDebuggerChannel {
  private nativeDebugger: WebContents['debugger'] | null = null
  private debuggerMessageHandler: ((...args: unknown[]) => void) | null = null
  private debuggerDetachHandler: ((...args: unknown[]) => void) | null = null
  private debuggerLease: ElectronDebuggerLease | null = null
  private attached = false
  private preset?: { client: WebSocket | null; metrics?: DeviceMetrics; identity?: number }
  private screencastPaintRelease: (() => void) | null = null
  private readonly describeProbeOwner = Symbol('cdp-debugger-channel')

  constructor(
    private readonly webContents: WebContents,
    private readonly responder: CdpClientResponseWriter,
    private readonly sessions: CdpSyntheticSessionRegistry,
    private readonly getClient: () => WebSocket | null,
    private readonly onDetached: () => void,
    private readonly holdPaint: CapturePaintHold
  ) {
    // A detached session cannot stop or consume its screencast, so stop painting for it.
    sessions.onScreencastSessionDetached(() => this.releaseScreencastPaint())
  }

  async attachDebugger(): Promise<void> {
    if (this.attached) {
      return
    }
    let lease: ElectronDebuggerLease
    try {
      lease = acquireElectronDebugger(this.webContents)
    } catch {
      throw new Error('Could not attach debugger. DevTools may already be open for this tab.')
    }
    const dbg = this.webContents.debugger
    this.nativeDebugger = dbg
    this.debuggerLease = lease
    this.attached = true

    this.debuggerMessageHandler = (_event: unknown, ...rest: unknown[]) => {
      const [method, params, sessionId] = rest as [
        string,
        Record<string, unknown>,
        string | undefined
      ]
      // Hide Orca-owned frame sessions and drags that the client did not request.
      if (
        isOrcaFrameSessionTraffic(this.webContents, method, params, sessionId || undefined) ||
        isOrcaInterceptedDrag(this.webContents, method)
      ) {
        return
      }
      noteClientFrameSession(this.webContents, method, params)
      const client = this.getClient()
      if (!client || client.readyState !== WebSocket.OPEN) {
        return
      }
      // Electron uses an empty root session ID; agent-browser expects its attachToTarget ID.
      const msg: Record<string, unknown> = { method, params: capPageTextInEvent(method, params) }
      msg.sessionId = sessionId || this.sessions.rootEventSessionId(method)
      try {
        this.responder.send(msg, client)
      } catch (error) {
        // JSON.stringify throws RangeError past the engine string limit, and that quits the app.
        if (!(error instanceof RangeError)) {
          throw error
        }
        console.warn('[cdp] dropped an oversized debugger event:', method)
      }
    }
    this.debuggerDetachHandler = () => {
      this.detachDebugger()
      this.onDetached()
    }
    dbg.on('message', this.debuggerMessageHandler)
    dbg.on('detach', this.debuggerDetachHandler)

    try {
      await dbg.sendCommand('Page.enable', {})
    } catch {
      /* The page domain may not be ready yet. */
    }
    if (this.debuggerLease !== lease) {
      throw new Error('Browser debugger was detached during startup')
    }
    if (this.webContents.isDestroyed() || !dbg.isAttached()) {
      this.detachDebugger()
      throw new Error('Browser tab is no longer available')
    }
  }

  detachDebugger(): void {
    const dbg = this.nativeDebugger
    const messageHandler = this.debuggerMessageHandler
    const detachHandler = this.debuggerDetachHandler
    const lease = this.debuggerLease
    this.nativeDebugger = null
    this.debuggerMessageHandler = null
    this.debuggerDetachHandler = null
    this.debuggerLease = null
    this.attached = false
    this.cancelPendingDescribeProbes()
    try {
      if (messageHandler) {
        dbg?.removeListener('message', messageHandler)
      }
      if (detachHandler) {
        dbg?.removeListener('detach', detachHandler)
      }
    } finally {
      lease?.release()
      syncDescribeProbeBudgetAfterLeaseRelease(this.webContents)
    }
  }

  async withDevicePreset<T>(run: () => Promise<T>): Promise<DevicePresetResult<T>> {
    const start = readSettingsEpoch()
    this.preset = { client: this.getClient() }
    try {
      const result = await run()
      return { result, metrics: this.preset.metrics, identity: this.preset.identity ?? start }
    } finally {
      this.preset = undefined
    }
  }

  sendDebuggerCommand(
    method: string,
    params: Record<string, unknown>,
    sessionId?: string
  ): Promise<unknown> {
    const active = sessionId === undefined ? this.preset : undefined
    const own = active?.client && this.getClient() === active.client
    const captured = own && active.metrics
    const preset = own && !captured && method === 'Emulation.setDeviceMetricsOverride'
    if (preset && viewerOwnsViewport(this.webContents)) {
      const { width, height, deviceScaleFactor, mobile } = params
      active.metrics = { width, height, deviceScaleFactor, mobile }
      return Promise.resolve({})
    }
    if (captured && !captured.touch && method === 'Emulation.setTouchEmulationEnabled') {
      captured.touch = true
      return Promise.resolve({})
    }
    const boundedParams = boundNetworkEnableParams(method, params)
    noteClientDragInterception(this.webContents, method, boundedParams, sessionId)
    noteGuestNetworkCommand(this.webContents, method, () => this.getClient() !== null)
    const options = { fromDebugger: true }
    const sent = sendGuestCdpCommand(this.webContents, method, boundedParams, sessionId, options)
    if (active && method === 'Emulation.setUserAgentOverride' && (!active.metrics || own)) {
      active.identity ??= readSettingsEpoch()
    }
    const endDragInSource = takeClientDragEnd(this.webContents, method, params, sessionId)
    // Not awaited: a slow source frame must not hold the client's reply.
    return endDragInSource ? sent.finally(() => void endDragInSource()) : sent
  }

  forwardCommand(
    client: WebSocket,
    clientId: number,
    method: string,
    params: Record<string, unknown>,
    msgSessionId?: string
  ): void {
    if (this.webContents.isDestroyed()) {
      this.responder.sendError(clientId, 'Browser tab is no longer available', client)
      return
    }
    const sessionId = this.sessions.resolveDebuggerSessionId(msgSessionId)
    let screencastHold: (() => void) | null = null
    try {
      screencastHold = this.trackScreencast(method, msgSessionId)
      const pending = this.sendDebuggerCommand(method, params, sessionId)
      const reply = isAccessibilityTreeMethod(method)
        ? pending.then((result) => {
            if (!this.responder.isActiveClient(client)) {
              return result
            }
            return maskPasswordAxTreeResult(
              result,
              (backendNodeId) => this.runBoundedDescribeNode(client, backendNodeId, sessionId),
              { isCancelled: () => !this.responder.isActiveClient(client) }
            )
          })
        : pending
      reply
        .then((result) => {
          if (!this.responder.isActiveClient(client)) {
            return
          }
          const selectorError = invalidSelectorError(method, result)
          if (selectorError) {
            this.responder.sendError(clientId, selectorError, client)
          } else {
            this.responder.sendResult(clientId, result, client)
          }
        })
        .catch((err: unknown) => {
          this.releaseFailedStartHold(screencastHold)
          if (this.responder.isActiveClient(client)) {
            this.responder.sendError(clientId, errorMessage(err), client)
          }
        })
    } catch (err) {
      this.releaseFailedStartHold(screencastHold)
      this.responder.sendError(clientId, errorMessage(err), client)
    }
  }

  releaseScreencastPaint(): void {
    const release = this.screencastPaintRelease
    this.screencastPaintRelease = null
    release?.()
  }

  private releaseFailedStartHold(hold: (() => void) | null): void {
    if (hold && hold === this.screencastPaintRelease) {
      this.releaseScreencastPaint()
    }
  }

  /** Returns the paint hold this start acquired, so only a failed first start releases it. */
  private trackScreencast(method: string, msgSessionId?: string): (() => void) | null {
    if (method === 'Page.startScreencast') {
      this.sessions.routeScreencastEventsTo(msgSessionId)
      if (!this.screencastPaintRelease) {
        const releases = [this.holdPaint(), holdBrowserPinchZoom(this.webContents)]
        this.screencastPaintRelease = () => releases.forEach((release) => release())
        return this.screencastPaintRelease
      }
    } else if (method === 'Page.stopScreencast') {
      this.releaseScreencastPaint()
    }
    return null
  }

  clearClientState(): void {
    this.releaseScreencastPaint()
    this.cancelPendingDescribeProbes()
  }

  cancelPendingDescribeProbes(): void {
    cancelOwnerDescribeProbeWaiters(this.webContents, this.describeProbeOwner)
  }

  private runBoundedDescribeNode(
    client: WebSocket,
    backendNodeId: number,
    sessionId?: string
  ): Promise<unknown> {
    return runBoundedNativeDescribeNode({
      webContents: this.webContents,
      owner: this.describeProbeOwner,
      isActive: () => this.attached && this.responder.isActiveClient(client),
      sendDescribe: () => this.sendDebuggerCommand('DOM.describeNode', { backendNodeId }, sessionId)
    })
  }
}
