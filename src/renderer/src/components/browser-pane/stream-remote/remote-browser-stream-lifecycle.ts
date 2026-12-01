import { RemoteBrowserPageSession } from './remote-browser-page-session'
import { RemoteBrowserPagePrompts } from './remote-browser-page-prompts'
import { RemoteBrowserHostContextMenus } from './remote-browser-host-context-menus'
import { openRemoteBrowserScreencastStream } from './remote-browser-screencast-subscription'
import { assertRemoteBrowserScreencastSupported } from './remote-browser-screencast-control'
import { RemoteBrowserStreamRestartScheduler } from './remote-browser-stream-restart-scheduler'
import { RemoteBrowserStreamLiveness } from './remote-browser-stream-liveness'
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
  areRemoteViewportSizesNear,
  RemoteBrowserOperationTokens,
  type RemoteBrowserStreamSubscription,
  type RemoteBrowserStreamToken,
  type RemoteBrowserViewportSize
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
  private streamViewportSize: RemoteBrowserViewportSize | null = null
  private readonly liveness = new RemoteBrowserStreamLiveness()
  private status: RemoteBrowserStreamStatus = REMOTE_BROWSER_STREAM_IDLE

  constructor(private readonly deps: RemoteBrowserStreamLifecycleDeps) {
    this.tokens = new RemoteBrowserOperationTokens(deps.identity)
    this.session = new RemoteBrowserPageSession({ ...deps, tokens: this.tokens })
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
    this.streamViewportSize = null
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
    const current = this.subscription
    const nextViewportSize = this.deps.readViewportSize()
    if (
      !current ||
      current.token.remotePageId !== pageId ||
      !nextViewportSize ||
      areRemoteViewportSizesNear(this.streamViewportSize, nextViewportSize) ||
      !this.tokens.isCurrentStreamToken(current.token)
    ) {
      return false
    }
    if (current.updateViewport?.(nextViewportSize, this.deps.getDeviceScaleFactor())) {
      this.streamViewportSize = nextViewportSize
      // In-place updates emit no `ready`, so re-sync CSS viewport even when preset size stays identical.
      void this.deps.syncViewport(pageId).catch(() => {})
      return true
    }
    this.retireInFlightWork()
    this.streamViewportSize = null
    const restartToken = this.tokens.createOperationToken(pageId)
    this.setStatus(REMOTE_BROWSER_STREAM_OPENING)
    current.unsubscribe()
    void this.startStream(pageId)
      .then((subscription) => subscription && this.adoptSubscription(subscription))
      .catch((error: unknown) => {
        if (restartToken && this.tokens.isCurrent(restartToken)) {
          this.reportStreamFailure(error, pageId)
        }
      })
    return true
  }

  abandonRemotePage(): void {
    this.tokens.setRemotePage(null)
    this.retireInFlightWork()?.unsubscribe()
    this.session.cancelTabInfoRefresh()
  }

  // Unmount: retire in-flight work without unsubscribing, which the stream effect's own teardown owns.
  dispose(): void {
    this.tokens.supersedeOperations()
    this.tokens.supersedeStream()
    this.tokens.releaseStreamToken()
    this.streamViewportSize = null
    this.liveness.clear()
    this.restartScheduler.cancel()
    this.session.cancelTabInfoRefresh()
  }

  // Retire pending work and return the displaced subscription for caller-owned teardown.
  private retireInFlightWork(): RemoteBrowserStreamSubscription | null {
    this.tokens.supersedeOperations()
    this.tokens.supersedeStream()
    this.tokens.releaseStreamToken()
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
    this.streamViewportSize = viewportSize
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
          onFrame: (bytes) => deps.handleFrameBytes(token, bytes),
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
    this.streamViewportSize = null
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
