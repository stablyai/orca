import type { BrowserScreencastResult } from '#shared/browser/runtime/runtime-browser-contracts'
import { BrowserError } from '../../../browser/browser-error'
import { randomUUID } from 'node:crypto'
import { CLEAN_FRAME_CAPTURE_BUDGET_MS } from '../../../browser/cdp/screencast/browser-screencast-clean-frame'
import { startBrowserScreencast } from '../../../browser/cdp/screencast/browser-screencast-stream'
import { browserManager } from '../../../browser/guest-lifecycle/manager/browser-manager'
import { rendererPublicationThrottle } from '../../../window/visibility/renderer-publication-throttle'
import { mintBrowserScreencastSubscriptionId } from './browser-screencast-subscription-id'
import {
  cancelScreencastSubscriberFrameRetry,
  flushCreditedScreencastFrame
} from './browser-screencast-subscriber-frame-delivery'
import {
  createBrowserScreencastFrameCredit,
  registerBrowserScreencastFrameCredit
} from './browser-screencast-frame-credit'
import { INITIAL_SCREENCAST_SUBSCRIBER_DELIVERY } from './browser-screencast-ghost-subscriber-eviction'
import type { BrowserScreencastSession } from '../../../browser/cdp/screencast/browser-screencast-stream-types'
import type { RpcBinarySender } from '../../rpc/transports/rpc-binary-sender'
import type { RuntimeBrowserCommandHost } from '../commands/browser-command-contracts'
import type { RuntimeBrowserCommandTargets } from '../commands/browser-command-targets'
import type { RuntimeBrowserTabCatalog } from '../tabs/browser-tab-catalog'
import {
  normalizeScreencastViewport,
  normalizeScreencastFrameBudget,
  hasScreencastViewportSize
} from './browser-screencast-budget'
import { attachScreencastBinaryControl } from './browser-screencast-binary-control'
import type {
  BrowserScreencastParams,
  BrowserScreencastStartResult,
  ActiveBrowserScreencastSubscriber,
  ActiveBrowserScreencastPage
} from './browser-screencast-contracts'
import { BrowserScreencastGuestReplacements } from './browser-screencast-guest-replacement'
import { holdScreencastWindowHost } from './browser-screencast-window-host'
import { browserScreencastPasswordGate } from './browser-screencast-password-gate'
import { watchScreencastViewerPageEvents } from './browser-screencast-viewer-page-events'
import { startScreencastViewerEvents } from './browser-screencast-viewer-events'
import {
  applyScreencastLaneFrameBudget,
  clearScreencastPageLanes,
  createScreencastLane,
  flushScreencastSubscriberPendingFrame,
  joinScreencastLane,
  leaveScreencastPage,
  recordInitialScreencastPageViewport,
  replayScreencastLaneFrameToJoiner,
  retireReconnectedScreencastSubscribers,
  screencastLaneViewers,
  startScreencastPageViewportUpdate
} from './browser-screencast-page-lanes'

export class RuntimeBrowserScreencasts {
  private readonly activeScreencastsByPageId = new Map<string, ActiveBrowserScreencastPage>()
  readonly guestSwaps = new BrowserScreencastGuestReplacements(this.activeScreencastsByPageId)
  private cleanFrameMarks = 0

  constructor(
    private readonly host: Pick<RuntimeBrowserCommandHost, 'getAvailableAuthoritativeWindowId'>,
    private readonly targets: Pick<
      RuntimeBrowserCommandTargets,
      'resolveBrowserCommandTarget' | 'resolveBrowserPageWebContents'
    >,
    private readonly catalog: Pick<
      RuntimeBrowserTabCatalog,
      'resolveClientHostedBrowserPage' | 'describeBrowserTab'
    >
  ) {}

  /** Streams a post-teardown marked frame; returns mark, undefined if unstreamed, or null on failure/abort. */
  async emitCleanFrame(
    browserPageId: string,
    signal?: AbortSignal,
    timeoutMs = CLEAN_FRAME_CAPTURE_BUDGET_MS
  ): Promise<number | null | undefined> {
    const active = this.activeScreencastsByPageId.get(browserPageId)
    if (!active?.session || active.stopping) {
      return undefined
    }
    if (timeoutMs <= 0 || signal?.aborted) {
      return null
    }
    const cleanMark = ++this.cleanFrameMarks
    const emitted = await active.session.emitCleanFrame(cleanMark, { signal, timeoutMs })
    return emitted ? cleanMark : null
  }

  async browserScreencast(
    params: BrowserScreencastParams,
    stream: {
      signal?: AbortSignal
      sendBinary: RpcBinarySender
      registerBinaryMessageHandler?: (handler: (bytes: Uint8Array) => void) => () => void
      emit?: (event: BrowserScreencastResult) => void
      pairedDeviceId?: string
      // The caller is an agent's CLI, not a person's viewer.
      agent?: boolean
      isBotShare?: boolean
    }
  ): Promise<BrowserScreencastStartResult> {
    if (await this.catalog.resolveClientHostedBrowserPage(params)) {
      throw new BrowserError(
        'browser_error',
        'Client-hosted browser pages do not support server screencast.'
      )
    }
    const target = await this.targets.resolveBrowserCommandTarget(params, {
      waitForFirstLoad: false
    })
    const { browserPageId } = this.targets.resolveBrowserPageWebContents(
      target.worktreeId,
      target.browserPageId
    )
    const subscriptionId = mintBrowserScreencastSubscriptionId(browserPageId, randomUUID())
    const viewport = normalizeScreencastViewport(params)
    const budget = normalizeScreencastFrameBudget(params)
    const { promise: subscriberDone, resolve: resolveSubscriberDone } =
      Promise.withResolvers<void>()
    let createdPageStream = false
    await this.guestSwaps.settle(browserPageId)
    let active = this.activeScreencastsByPageId.get(browserPageId)
    // Read the guest only now: a replacement swaps it while this viewer waits.
    const { webContents: guest } = this.targets.resolveBrowserPageWebContents(
      target.worktreeId,
      browserPageId
    )
    // A guest swap ends this stream; a viewer that comes back subscribes to the new guest.
    const requestCleanFrame = () => this.emitCleanFrame(browserPageId)
    const withholdFrames = browserScreencastPasswordGate(guest.id, stream.agent, requestCleanFrame)
    if (!active) {
      createdPageStream = true
      const subscribers = new Map<string, ActiveBrowserScreencastSubscriber>()
      const pageEvents = watchScreencastViewerPageEvents(guest, subscribers)
      const firstLaneViewers = new Set<string>()
      const pendingRecord: Omit<ActiveBrowserScreencastPage, 'started'> = {
        format: params.format,
        session: null,
        stopping: false,
        subscribers,
        viewportOwnerSubscriptionId: null,
        lanes: [],
        pointer: pageEvents.pointer
      }
      const failStream = (message: string): void => {
        for (const subscriber of pendingRecord.subscribers.values()) {
          subscriber.emit?.({ type: 'error', message })
        }
        // Terminal errors must force newcomers onto a fresh stream; a starting one stops once started.
        pendingRecord.stopping = true
        pendingRecord.session?.stop()
      }
      const windowHost = holdScreencastWindowHost(guest, this.host, failStream)
      // Active-tab covers hide the guest widget independently of the host.
      const releaseGuestThrottle = rendererPublicationThrottle.acquire(guest)
      const started = startBrowserScreencast(guest, {
        format: params.format,
        ...budget,
        ...viewport,
        holdPaint: () => browserManager.paintHolds.holdPaintForCapture(guest.id),
        setHostViewport: (size, opts) =>
          browserManager.setScreencastViewportInPane?.(browserPageId, guest.id, size, opts) ??
          Promise.resolve(false),
        ...screencastLaneViewers(pendingRecord, firstLaneViewers),
        onEvent: (event) => {
          for (const subscriber of pendingRecord.subscribers.values()) {
            subscriber.emit?.(event)
          }
        },
        onError: failStream,
        ...windowHost.captureOptions
      })
      const firstLane = started.then((session) => session.firstLane)
      pendingRecord.lanes.push(createScreencastLane(firstLane, firstLaneViewers, budget))
      const record: ActiveBrowserScreencastPage = Object.assign(pendingRecord, { started })
      active = record
      this.activeScreencastsByPageId.set(browserPageId, record)
      void record.started
        .then((session) => {
          record.session = session
          if (record.stopping) {
            session.stop()
          }
          return session.done
        })
        .finally(() => {
          pageEvents.stop()
          releaseGuestThrottle()
          windowHost.release()
          if (this.activeScreencastsByPageId.get(browserPageId) === record) {
            this.activeScreencastsByPageId.delete(browserPageId)
          }
          for (const subscriber of pendingRecord.subscribers.values()) {
            cancelScreencastSubscriberFrameRetry(subscriber)
            subscriber.resolveDone()
          }
          pendingRecord.subscribers.clear()
          clearScreencastPageLanes(pendingRecord.lanes)
        })
        .catch(() => {})
    }
    const pageStream = active
    const lane = createdPageStream
      ? pageStream.lanes[0]!
      : joinScreencastLane(pageStream, budget, (viewers) =>
          screencastLaneViewers(pageStream, viewers)
        )
    const subscriber: ActiveBrowserScreencastSubscriber = {
      sendBinary: stream.sendBinary,
      emit: stream.emit,
      done: subscriberDone,
      resolveDone: resolveSubscriberDone,
      viewport,
      budget,
      lane,
      pendingFrame: null,
      pendingFrameRetry: null,
      pairedDeviceId: stream.pairedDeviceId,
      delivery: INITIAL_SCREENCAST_SUBSCRIBER_DELIVERY,
      frameCredit: null,
      pointerEvents: params.pointerEvents === 1,
      contextMenus: params.contextMenus === 1,
      stopViewerEvents: null,
      stopBinaryControl: null,
      ...(withholdFrames ? { withholdFrames } : {})
    }
    if (params.frameAck === 1) {
      const credit = createBrowserScreencastFrameCredit({
        onCreditAvailable: () => flushCreditedScreencastFrame(subscriber)
      })
      subscriber.frameCredit = {
        credit,
        release: registerBrowserScreencastFrameCredit(subscriptionId, stream.pairedDeviceId, credit)
      }
    }
    const binaryControlRegistered =
      params.binaryControl === 1 &&
      attachScreencastBinaryControl({
        active,
        subscriptionId,
        subscriber,
        registerBinaryMessageHandler: stream.registerBinaryMessageHandler
      })
    active.subscribers.set(subscriptionId, subscriber)
    lane.subscriptionIds.add(subscriptionId)
    // A sizeless viewport owner would clear emulation for every viewer.
    if (hasScreencastViewportSize(viewport)) {
      active.viewportOwnerSubscriptionId = subscriptionId
    }
    let session: BrowserScreencastSession
    try {
      session = await active.started
    } catch (error) {
      active.subscribers.delete(subscriptionId)
      lane.subscriptionIds.delete(subscriptionId)
      cancelScreencastSubscriberFrameRetry(subscriber)
      resolveSubscriberDone()
      throw error
    }
    try {
      if (createdPageStream) {
        recordInitialScreencastPageViewport(active, subscriptionId, viewport)
      } else {
        const ownsViewport = active.viewportOwnerSubscriptionId === subscriptionId
        if (ownsViewport) {
          await startScreencastPageViewportUpdate(active, session, viewport, subscriptionId).done
        }
        await lane.opened
        await applyScreencastLaneFrameBudget(active, lane)
        if (!ownsViewport) {
          replayScreencastLaneFrameToJoiner(active, lane, subscriptionId, subscriber)
        }
      }
    } catch (error) {
      leaveScreencastPage(active, subscriptionId, session)
      throw error
    }
    // Retire a reconnected device's old socket only after its replacement successfully joins.
    retireReconnectedScreencastSubscribers(active, subscriptionId, stream.pairedDeviceId, session)
    return {
      subscriptionId,
      // Flush with ready instead of waiting for the retry tick.
      flushPendingFrame: () => flushScreencastSubscriberPendingFrame(active, subscriptionId),
      startViewerEvents: () => {
        const subscriber = active.subscribers.get(subscriptionId)
        if (subscriber) {
          subscriber.stopViewerEvents = startScreencastViewerEvents(
            { guestWebContentsId: guest.id, browserPageId },
            params,
            stream
          )
        }
      },
      session: {
        done: subscriberDone,
        stop: () => leaveScreencastPage(active, subscriptionId, session),
        updateViewport: session.updateViewport
      },
      ready: {
        type: 'ready',
        subscriptionId,
        browserPageId,
        format: active.format,
        tab: this.catalog.describeBrowserTab(browserPageId, target.worktreeId),
        ...(subscriber.frameCredit ? { frameAck: true as const } : {}),
        ...(params.positionedWheel === 1 ? { positionedWheel: true as const } : {}),
        ...(binaryControlRegistered ? { binaryControl: true as const } : {}),
        ...(subscriber.pointerEvents ? { pointer: active.pointer() } : {}),
        ...(subscriber.contextMenus ? { contextMenus: true as const } : {})
      }
    }
  }
}
