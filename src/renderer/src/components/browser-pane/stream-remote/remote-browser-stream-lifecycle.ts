import { frameDrawnServerTabOfPage } from './frame-drawn-server-browser-tab'
import { RemoteBrowserPageSession } from './remote-browser-page-session'
import { RemoteBrowserPagePrompts } from './remote-browser-page-prompts'
import { RemoteBrowserHostContextMenus } from './remote-browser-host-context-menus'
import { openRemoteBrowserScreencastStream } from './remote-browser-screencast-subscription'
import { assertRemoteBrowserScreencastSupported } from './remote-browser-screencast-control'
import { RemoteBrowserStreamRestartScheduler } from './remote-browser-stream-restart-scheduler'
import { RemoteBrowserStreamLiveness } from './remote-browser-stream-liveness'
import { RemoteBrowserViewportUpdateTracker } from './remote-browser-viewport-update-tracker'
import { createRemoteBrowserStreamRestartAttempt } from './remote-browser-stream-restart-attempt'
import {
  REMOTE_BROWSER_STREAM_LIVE,
  REMOTE_BROWSER_STREAM_OPENING,
  remoteBrowserStreamLostNotice,
  remoteBrowserStreamRetrying,
  remoteBrowserStreamStopped,
  REMOTE_BROWSER_STREAM_IDLE,
  remoteBrowserStreamNotice,
  type RemoteBrowserStreamStatus
} from './remote-browser-stream-status'
import {
  isRemoteBrowserPageMissingError,
  resolveRemoteBrowserStreamFailure
} from './remote-browser-stream-errors'
import {
  toOperationToken,
  RemoteBrowserOperationTokens,
  type RemoteBrowserStreamSubscription,
  type RemoteBrowserStreamToken
} from './remote-browser-stream-tokens'
import type { RemoteBrowserStreamLifecycleDeps } from './remote-browser-stream-lifecycle-deps'

// Own one pane’s screencast and bounded recovery outside React so races can be driven with injected dependencies.
export class RemoteBrowserStreamLifecycle {
  readonly tokens: RemoteBrowserOperationTokens
  readonly session: RemoteBrowserPageSession
  /** Whether this pane's stream reports the page's own menus, and the menus it reports. */
  readonly hostContextMenus = new RemoteBrowserHostContextMenus()
  private readonly restartScheduler: RemoteBrowserStreamRestartScheduler
  private subscription: RemoteBrowserStreamSubscription | null = null
  private readonly viewportUpdates: RemoteBrowserViewportUpdateTracker
  private readonly liveness = new RemoteBrowserStreamLiveness()
  private status: RemoteBrowserStreamStatus = REMOTE_BROWSER_STREAM_IDLE

  constructor(private readonly deps: RemoteBrowserStreamLifecycleDeps) {
    this.tokens = new RemoteBrowserOperationTokens(deps.identity)
    const joins = { frameDrawnServerTab: frameDrawnServerTabOfPage }
    this.session = new RemoteBrowserPageSession({ ...joins, ...deps, tokens: this.tokens })
    this.viewportUpdates = new RemoteBrowserViewportUpdateTracker(
      (token) =>
        this.tokens.isCurrentStreamToken(token) &&
        void this.deps.syncViewport(token.remotePageId).catch(() => {})
    )
    // Attempts can end before ready without throwing; exhaustion still needs a notice containing Reconnect.
    this.restartScheduler = new RemoteBrowserStreamRestartScheduler(undefined, () =>
      this.setStatus(
        remoteBrowserStreamStopped(
          remoteBrowserStreamNotice(this.status) ?? remoteBrowserStreamLostNotice()
        )
      )
    )
  }

  private setStatus(status: RemoteBrowserStreamStatus): void {
    this.status = status
    this.deps.setStatus(status)
  }

  forgetStreamViewportSize(): void {
    this.viewportUpdates.reset()
  }

  open(): () => void {
    let cancelled = false
    const { tokens } = this
    // Reopening starts a fresh budget and replaces any exhausted status.
    this.setStatus(REMOTE_BROWSER_STREAM_OPENING)
    this.retireInFlightWork()?.unsubscribe()
    const operationToken = tokens.createOperationToken()
    if (!operationToken) {
      this.setStatus(REMOTE_BROWSER_STREAM_IDLE)
      return () => {}
    }
    const handleOpenFailure = (error: unknown): void => {
      if (!cancelled) {
        this.reportStreamFailure(error, tokens.remotePage, 'opening')
      }
    }
    void this.session
      .ensureRemotePageWithTab(operationToken)
      .then(async (ensured) => {
        if (!ensured || cancelled || !tokens.isCurrent(operationToken)) {
          return
        }
        const { pageId, tab: initialTab } = ensured
        const pageToken = { ...operationToken, remotePageId: pageId }
        if (initialTab) {
          this.session.captureTabInfoAdmission(pageToken).apply(initialTab)
        } else {
          let readFailed = false
          await this.session.refreshTabInfo(pageToken, {
            onError: (error) => {
              readFailed = true
              handleOpenFailure(error)
            }
          })
          if (readFailed || cancelled || !tokens.isCurrent(pageToken)) {
            return
          }
        }
        const subscription = await this.startStream(pageId)
        if (cancelled || !subscription) {
          subscription?.unsubscribe()
          return
        }
        this.adoptSubscription(subscription)
      })
      .catch(handleOpenFailure)
    return () => {
      cancelled = true
      this.retireInFlightWork()?.unsubscribe()
    }
  }

  private reportStreamFailure(error: unknown, pageId: string | null, context?: 'opening'): void {
    if (isRemoteBrowserPageMissingError(error)) {
      this.deps.closeMissingRemotePage(pageId)
      return
    }
    const failure = resolveRemoteBrowserStreamFailure(error, context)
    if (failure.logRawError) {
      console.warn(
        context === 'opening'
          ? '[browser-pane] remote browser failed to open:'
          : '[browser-pane] remote stream resize failed:',
        error
      )
    }
    if (!this.restartScheduler.isScheduled) {
      this.setStatus(remoteBrowserStreamStopped(failure.message))
    }
  }

  // Prefer in-place binary viewport updates when the host supports them; fall back to restarting older streams.
  restartForViewport(pageId: string): boolean {
    return this.viewportUpdates.requestUpdate({
      current: this.subscription,
      pageId,
      nextViewportSize: this.deps.readViewportSize(),
      deviceScaleFactor: this.deps.getDeviceScaleFactor(),
      isCurrentSubscription: (sub) =>
        this.subscription === sub && this.tokens.isCurrentStreamToken(sub.token),
      onFallback: (current) => {
        this.retireInFlightWork()
        this.viewportUpdates.reset()
        const restartToken = this.tokens.createOperationToken(pageId)
        this.setStatus(REMOTE_BROWSER_STREAM_OPENING)
        current.unsubscribe()
        void this.startStream(pageId).then(
          (sub) => sub && this.adoptSubscription(sub),
          (error: unknown) =>
            restartToken &&
            this.tokens.isCurrent(restartToken) &&
            this.reportStreamFailure(error, pageId)
        )
      }
    })
  }

  abandonRemotePage(): void {
    this.tokens.setRemotePage(null)
    this.retireInFlightWork()?.unsubscribe()
    this.session.cancelTabInfoRefresh()
  }

  // Unmount: retire in-flight work and unsubscribe any active stream (idempotent if stream cleanup already ran).
  dispose(): void {
    this.retireInFlightWork()?.unsubscribe()
    this.viewportUpdates.reset()
    this.session.cancelTabInfoRefresh()
  }

  // Retire pending work and return the displaced subscription for caller-owned teardown.
  private retireInFlightWork(): RemoteBrowserStreamSubscription | null {
    this.tokens.retireAll()
    this.viewportUpdates.clearPending()
    this.liveness.clear()
    const previous = this.subscription
    this.subscription = null
    this.restartScheduler.cancel()
    return previous
  }

  private adoptSubscription(subscription: RemoteBrowserStreamSubscription): void {
    if (!this.tokens.isCurrentStreamToken(subscription.token)) {
      subscription.unsubscribe()
      return
    }
    this.subscription = subscription
    // A resize during open had no subscription to restart; apply the missed size now.
    this.restartForViewport(subscription.token.remotePageId)
  }

  private async startStream(pageId: string): Promise<RemoteBrowserStreamSubscription | null> {
    const { tokens, deps } = this
    const operationToken = tokens.createOperationToken(pageId)
    if (!operationToken || !tokens.isCurrent(operationToken)) {
      return null
    }
    const target = { kind: 'environment' as const, environmentId: operationToken.environmentId }
    await assertRemoteBrowserScreencastSupported({
      environmentId: target.environmentId,
      supportsScreencast: deps.supportsScreencast,
      callRpc: deps.callRpc
    })
    if (!tokens.isCurrent(operationToken)) {
      return null
    }
    const viewportSize = await deps.waitForViewportSize()
    // Viewport measurement can await frames; recheck ownership before claiming the stream token or cancelling its ready deadline.
    if (!tokens.isCurrent(operationToken)) {
      return null
    }
    this.viewportUpdates.setConfirmed(viewportSize)
    const token = tokens.claimStreamToken(operationToken, pageId)
    const admitsTabInfo = this.session.captureTabInfoAdmission(toOperationToken(token))
    // Treat a silent host as a drop so it spends the same bounded retry budget.
    this.liveness.watch(() => {
      if (this.tokens.isCurrentStreamToken(token)) {
        this.handleStreamClosed(token, true)
      }
    })
    try {
      const subscription = await openRemoteBrowserScreencastStream(
        deps.subscribeScreencast,
        {
          environmentId: target.environmentId,
          worktree: deps.getWorktreeSelector(),
          pageId,
          viewportSize,
          deviceScaleFactor: deps.getDeviceScaleFactor()
        },
        {
          isCurrent: () => tokens.isCurrentStreamToken(token),
          onReady: (event) => {
            this.liveness.markReady()
            this.setStatus(REMOTE_BROWSER_STREAM_LIVE)
            admitsTabInfo.apply(event.tab)
            void deps.syncViewport(event.browserPageId).catch(() => {})
          },
          onEnded: () => this.handleStreamClosed(token, true),
          onFailed: (message) => {
            this.setStatus(remoteBrowserStreamStopped(message))
            this.handleStreamClosed(token, false)
          },
          onTransportError: () => {
            this.liveness.stopWaitingForReady()
            this.setStatus(remoteBrowserStreamStopped(remoteBrowserStreamLostNotice()))
          },
          onPageMissing: () => deps.closeMissingRemotePage(pageId),
          onFrame: (bytes) => {
            this.viewportUpdates.confirmFromFrame(token, bytes)
            deps.handleFrameBytes(token, bytes)
          },
          onViewportUpdated: (event) => this.viewportUpdates.confirmFromEvent(token, event),
          onViewportUpdateFailed: (event) => {
            if (this.viewportUpdates.failFromEvent(token, event)) {
              this.handleStreamClosed(token, true)
            }
          },
          ...deps.viewerEvents,
          hostContextMenus: this.hostContextMenus,
          onClosed: () => this.handleStreamClosed(token, true),
          pagePrompts: new RemoteBrowserPagePrompts(deps)
        }
      )
      return { token, ...subscription }
    } catch (error) {
      if (tokens.isCurrentStreamToken(token)) {
        this.liveness.clear()
        tokens.releaseStreamToken()
      }
      throw error
    }
  }

  private handleStreamClosed(token: RemoteBrowserStreamToken, restart: boolean): void {
    if (!this.tokens.isCurrentStreamToken(token)) {
      return
    }
    const wasHealthy = this.liveness.settle()
    if (restart && wasHealthy) {
      this.restartScheduler.reset()
    }
    const current = this.subscription
    this.subscription = null
    this.tokens.releaseStreamToken()
    this.viewportUpdates.reset()
    if (restart) {
      this.setStatus(remoteBrowserStreamRetrying(null))
      current?.unsubscribe()
      this.scheduleStreamRestart(token)
      return
    }
    this.deps.clearFrame()
    current?.unsubscribe()
  }

  private scheduleStreamRestart(token: RemoteBrowserStreamToken): void {
    if (!this.tokens.isCurrentStreamOperation(token)) {
      return
    }
    this.restartScheduler.schedule(
      createRemoteBrowserStreamRestartAttempt(token, {
        tokens: this.tokens,
        session: this.session,
        setStatus: (status) => this.setStatus(status),
        closeMissingRemotePage: (id) => this.deps.closeMissingRemotePage(id),
        startStream: (pageId) => this.startStream(pageId),
        adoptSubscription: (sub) => this.adoptSubscription(sub)
      })
    )
  }
}
