import type { RuntimeMetadata } from '../../../../shared/remote-runtime/bootstrap/runtime-bootstrap'
import { BROWSER_UNAVAILABLE_ERROR_CODE } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type {
  BrowserScreencastReadyResult,
  BrowserScreencastResult
} from '../../../../shared/browser/runtime/runtime-browser-contracts'
import { BrowserError } from '../../../browser/browser-error'
import type { RuntimeBrowserCommandHost } from '../../../runtime/browser/commands/browser-command-contracts'
import { registerBrowserScreencastFrameCredit } from '../../../runtime/browser/screencast/browser-screencast-frame-credit'
import { SCREENCAST_PENDING_FRAME_RETRY_MS } from '../../../runtime/browser/screencast/browser-screencast-subscriber-frame-delivery'
import type { BrowserScreencastStartResult } from '../../../runtime/browser/screencast/browser-screencast-contracts'
import type { RpcBinarySender } from '../../../runtime/rpc/transports/rpc-binary-sender'
import { openOrcadSidecarStream } from './electron-sidecar-stream-client'
import type { ElectronSidecarTabRegistry } from './electron-sidecar-tab-registry'

// A viewer that joins mid-prompt hears at most this many held events once its gate opens.
const MAX_BUFFERED_VIEWER_EVENTS = 64

export type ElectronSidecarScreencastOptions = {
  metadata: RuntimeMetadata
  tabs: ElectronSidecarTabRegistry
  host: RuntimeBrowserCommandHost
  sendBinary: RpcBinarySender
  emit: (event: BrowserScreencastResult) => void
  pairedDeviceId?: string
  /** Cancels the sidecar connection if the caller aborts before the stream becomes ready. */
  signal?: AbortSignal
}

/** Command-surface entry: validates the sidecar, then proxies one `browserScreencast` call.
 *  The capability gate lives in runtime-status advertisement and the viewer's pre-stream check;
 *  a sidecar too old to know `browser.screencast` answers method_not_found on this socket. */
export async function proxyElectronSidecarScreencast(
  host: RuntimeBrowserCommandHost,
  metadata: RuntimeMetadata | null,
  tabs: ElectronSidecarTabRegistry,
  args: unknown[]
): Promise<unknown> {
  if (!metadata) {
    throw new BrowserError(
      BROWSER_UNAVAILABLE_ERROR_CODE,
      'The Electron browser provider is not running.'
    )
  }
  // The command surface hands over `unknown[]`; the process file is the only caller and always
  // passes the viewer's stream callbacks in this exact shape.
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: sole caller (ElectronServeBrowserProcess.invoke) builds this tuple.
  const [params, stream] = args as [
    Record<string, unknown> | undefined,
    {
      sendBinary: RpcBinarySender
      emit?: (event: BrowserScreencastResult) => void
      pairedDeviceId?: string
      signal?: AbortSignal
    }
  ]
  return startElectronSidecarScreencast(params ?? {}, {
    metadata,
    tabs,
    host,
    sendBinary: stream?.sendBinary ?? (() => false),
    emit: stream?.emit ?? (() => undefined),
    pairedDeviceId: stream?.pairedDeviceId,
    signal: stream?.signal
  })
}

/**
 * Proxy one `browser.screencast` stream from the installed Electron sidecar to a paired viewer.
 * The sidecar mints its own page ids and subscription; this translates ids in both directions,
 * holds frames until the caller's pre-ready gate opens, and forwards the viewer's frame acks so
 * the sidecar's credit window keeps flowing.
 */
export async function startElectronSidecarScreencast(
  params: Record<string, unknown>,
  options: ElectronSidecarScreencastOptions
): Promise<BrowserScreencastStartResult> {
  const worktreeId =
    typeof params.worktree === 'string'
      ? (await options.host.resolveBrowserWorkspace(params.worktree)).id
      : undefined
  const requestedPageId = typeof params.page === 'string' ? params.page : undefined
  const targetPage = requestedPageId
    ? options.tabs.require(requestedPageId, worktreeId)
    : options.tabs.active(worktreeId)

  let pendingFrame: Uint8Array | null = null
  let framesUnlocked = false
  let viewerEventsStarted = false
  const bufferedEvents: BrowserScreencastResult[] = []
  let releaseCredit: (() => void) | null = null
  let ended = false
  // The newest frame the viewer's socket refused under backpressure; an idle page may never
  // produce another to replace it, so it is retried until it lands or the stream ends.
  let retryFrame: Uint8Array | null = null
  let retryTimer: NodeJS.Timeout | null = null
  let resolveDone!: () => void
  const done = new Promise<void>((resolve) => {
    resolveDone = resolve
  })
  const cancelFrameRetry = (): void => {
    if (retryTimer) {
      clearTimeout(retryTimer)
      retryTimer = null
    }
    retryFrame = null
  }
  const end = (): void => {
    if (ended) {
      return
    }
    ended = true
    cancelFrameRetry()
    releaseCredit?.()
    releaseCredit = null
    resolveDone()
  }
  const scheduleFrameRetry = (): void => {
    if (retryTimer) {
      return
    }
    retryTimer = setTimeout(() => {
      retryTimer = null
      const bytes = retryFrame
      if (!bytes || ended) {
        return
      }
      if (options.sendBinary(bytes, { dropWhenBacklogged: true }) === 'backlogged') {
        scheduleFrameRetry()
      } else {
        retryFrame = null
      }
    }, SCREENCAST_PENDING_FRAME_RETRY_MS)
    // A pending retry alone must not hold the process open.
    retryTimer.unref?.()
  }
  const deliverFrame = (bytes: Uint8Array): void => {
    if (options.sendBinary(bytes, { dropWhenBacklogged: true }) === 'backlogged') {
      retryFrame = bytes
      scheduleFrameRetry()
      return
    }
    retryFrame = null
  }

  const { stream, ready: readyEvent } = await openOrcadSidecarStream(
    options.metadata,
    'browser.screencast',
    // `driverEvents` is stripped: orcad owns the page's driver state and publishes it to viewers
    // itself. Forwarding the sidecar's would let it emit `driver: idle` over orcad's `driver: mobile`.
    { ...params, page: targetPage.sidecarPageId, worktree: undefined, driverEvents: undefined },
    {
      onEvent: (event) => {
        // The sidecar never asks for driver events; drop any it still emits so orcad stays
        // authoritative for who drives the page.
        if (event.type === 'driver') {
          return
        }
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stream events are BrowserScreencastResult values the sidecar already validated.
        const rewritten = event as BrowserScreencastResult
        if (viewerEventsStarted) {
          options.emit(rewritten)
          return
        }
        if (bufferedEvents.length >= MAX_BUFFERED_VIEWER_EVENTS) {
          bufferedEvents.shift()
        }
        bufferedEvents.push(rewritten)
      },
      onFrame: (bytes) => {
        if (!framesUnlocked) {
          // Keep only the newest: a live stream is worse with stale frames than without.
          pendingFrame = bytes
          return
        }
        deliverFrame(bytes)
      },
      onEnd: end
    },
    undefined,
    options.signal
  )
  // The sidecar's ready event is a BrowserScreencastReadyResult; rewriteResult only renames ids.
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the stream client only resolves on a `type: 'ready'` event.
  const ready = options.tabs.rewriteResult(readyEvent) as BrowserScreencastReadyResult
  // A `ready` and `end` in the same NDJSON chunk end the stream before this runs; registering
  // credit then would leak, since `end` already released it.
  if (ready.frameAck === true && !ended) {
    const { subscriptionId } = ready
    releaseCredit = registerBrowserScreencastFrameCredit(subscriptionId, options.pairedDeviceId, {
      canSend: () => true,
      recordSent: () => undefined,
      // The sidecar owns the frames; the viewer's ack only has to reach its credit window.
      acknowledge: (seq) => {
        void stream
          .sendUnary('browser.screencast.ack', { subscriptionId, seq })
          .catch(() => undefined)
      },
      dispose: () => undefined
    })
  }

  return {
    subscriptionId: ready.subscriptionId,
    ready,
    session: {
      done,
      stop: () => {
        stream.close()
        end()
      },
      // The sidecar's stream owns the page viewport; no mid-stream resize RPC exists to proxy.
      updateViewport: async () => undefined
    },
    flushPendingFrame: () => {
      framesUnlocked = true
      const bytes = pendingFrame
      pendingFrame = null
      if (bytes) {
        deliverFrame(bytes)
      }
    },
    startViewerEvents: () => {
      if (viewerEventsStarted) {
        return
      }
      viewerEventsStarted = true
      for (const event of bufferedEvents.splice(0)) {
        options.emit(event)
      }
    }
  }
}
