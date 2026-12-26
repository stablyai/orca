import { RemoteRuntimeClientError } from '../../../../../shared/remote-runtime/remote-runtime-client-error'
import { frameDrawnServerTabOfPage } from './frame-drawn-server-browser-tab'
import { RemoteBrowserPageSession } from './remote-browser-page-session'
import { RemoteBrowserPagePrompts } from './remote-browser-page-prompts'
import { RemoteBrowserHostContextMenus } from './remote-browser-host-context-menus'
import { openRemoteBrowserScreencastStream } from './remote-browser-screencast-subscription'
import { assertRemoteBrowserScreencastSupported } from './remote-browser-screencast-control'
import { RemoteBrowserStreamRestartScheduler } from './remote-browser-stream-restart-scheduler'
import { RemoteBrowserStreamLiveness } from './remote-browser-stream-liveness'
import { RemoteBrowserViewportUpdateTracker } from './remote-browser-viewport-update-tracker'
import { openRemoteBrowserPage } from './remote-browser-stream-restart-attempt'
import {
  REMOTE_BROWSER_STREAM_LIVE,
  REMOTE_BROWSER_STREAM_OPENING,
  remoteBrowserStreamRetrying,
  remoteBrowserStreamStopped,
  REMOTE_BROWSER_STREAM_IDLE
} from './remote-browser-stream-status'
import {
  isRemoteBrowserPageMissingError,
  resolveRemoteBrowserStreamFailure
} from './remote-browser-stream-errors'
import {
  toOperationToken,
  RemoteBrowserOperationTokens,
  type RemoteBrowserOperationToken,
  type RemoteBrowserStreamSubscription,
  type RemoteBrowserStreamToken
} from './remote-browser-stream-tokens'
import type { RemoteBrowserStreamLifecycleDeps } from './remote-browser-stream-lifecycle-deps'
import { createRemoteBrowserRecoveryTracker } from '@/diagnostics/telemetry/remote-outcome-telemetry'
import type { RuntimeStatus } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'

// Own one pane’s screencast and recovery outside React so races can be driven with injected dependencies.
export class RemoteBrowserStreamLifecycle {
  readonly tokens: RemoteBrowserOperationTokens
  readonly session: RemoteBrowserPageSession
  /** Whether this pane's stream reports the page's own menus, and the menus it reports. */
  readonly hostContextMenus = new RemoteBrowserHostContextMenus()
  private readonly restartScheduler: RemoteBrowserStreamRestartScheduler
  private subscription: RemoteBrowserStreamSubscription | null = null
  private readonly viewportUpdates: RemoteBrowserViewportUpdateTracker
  private retryNotice: string | null = null
  private readonly recovery = createRemoteBrowserRecoveryTracker()
  private readonly liveness = new RemoteBrowserStreamLiveness()

  constructor(private readonly deps: RemoteBrowserStreamLifecycleDeps) {
    this.tokens = new RemoteBrowserOperationTokens(deps.identity)
    const joins = { frameDrawnServerTab: frameDrawnServerTabOfPage }
    this.session = new RemoteBrowserPageSession({ ...joins, ...deps, tokens: this.tokens })
    this.viewportUpdates = new RemoteBrowserViewportUpdateTracker(
      (token) =>
        this.tokens.isCurrentStreamToken(token) &&
        void this.deps.syncViewport(token.remotePageId).catch(() => {})
    )
    this.restartScheduler = new RemoteBrowserStreamRestartScheduler((notice) => {
      this.recovery.onBudgetExhausted()
      this.deps.setStatus(remoteBrowserStreamStopped(notice))
    })
  }

  contactRegained(): void {
    this.restartScheduler.contactRegained()
  }

  forgetStreamViewportSize(): void {
    this.viewportUpdates.reset()
  }

  open(): () => void {
    this.deps.setStatus(REMOTE_BROWSER_STREAM_OPENING)
    this.retireInFlightWork()?.unsubscribe()
    const token = this.tokens.createOperationToken()
    if (!token) {
      this.deps.setStatus(REMOTE_BROWSER_STREAM_IDLE)
      return () => {}
    }
    openRemoteBrowserPage(token, {
      session: this.session,
      tokens: this.tokens,
      attach: (page, refresh, passive) => this.attach(page, refresh, passive, 'opening'),
      reportStreamFailure: (error, retry) =>
        this.reportStreamFailure(error, token, 'opening', retry)
    })
    return () => this.retireInFlightWork()?.unsubscribe()
  }

  private async attach(
    token: RemoteBrowserOperationToken,
    refresh: boolean,
    passive: boolean,
    phase: 'opening' | 'restart' = 'restart'
  ): Promise<void> {
    if (!token.remotePageId || !this.tokens.isCurrent(token)) {
      return
    }
    try {
      if (refresh) {
        // Older hosts can report a missing tab from a client-only list. The same-ID attach confirms it.
        await this.session.refreshTabInfo(token, { passive }).catch((error: unknown) => {
          if (!passive || !isRemoteBrowserPageMissingError(error)) {
            throw error
          }
        })
      }
      if (!this.tokens.isCurrent(token)) {
        return
      }
      const sub = await this.startStream(token.remotePageId, passive)
      if (sub) {
        this.adoptSubscription(sub)
      }
    } catch (error) {
      if (this.tokens.isCurrent(token)) {
        this.reportStreamFailure(error, token, phase)
      }
    }
  }

  private reportStreamFailure(
    error: unknown,
    token: RemoteBrowserOperationToken,
    phase: 'opening' | 'restart' = 'restart',
    retry: (() => Promise<void>) | null = () => this.attach(token, true, true, phase)
  ): void {
    if (isRemoteBrowserPageMissingError(error)) {
      this.recovery.onPageMissing()
      this.deps.closeMissingRemotePage(token.remotePageId)
      return
    }
    const failure = resolveRemoteBrowserStreamFailure(error, phase)
    if (error && failure.logRawError && this.retryNotice !== failure.message) {
      console.warn('[browser-pane] remote stream failed:', error)
    }
    if (!retry || !failure.shouldRetry) {
      this.recovery.onStopped(error)
      this.deps.clearFrame()
      this.deps.setStatus(remoteBrowserStreamStopped(failure.message))
      return
    }
    if (this.retryNotice === null) {
      this.deps.setStatus(remoteBrowserStreamRetrying(null))
    }
    this.retryNotice = failure.message
    this.restartScheduler.schedule({
      run: retry,
      transport: failure.transport === true,
      notice: failure.message
    })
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
        this.deps.setStatus(REMOTE_BROWSER_STREAM_OPENING)
        current.unsubscribe()
        if (restartToken) {
          void this.attach(restartToken, false, false)
        }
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
    this.recovery.reset()
    const previous = this.subscription
    this.subscription = null
    this.retryNotice = null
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

  private async startStream(
    pageId: string,
    passive: boolean
  ): Promise<RemoteBrowserStreamSubscription | null> {
    const { tokens, deps } = this
    const operationToken = tokens.createOperationToken(pageId)
    if (!operationToken || !tokens.isCurrent(operationToken)) {
      return null
    }
    const target = { kind: 'environment' as const, environmentId: operationToken.environmentId }
    await assertRemoteBrowserScreencastSupported({
      environmentId: target.environmentId,
      supportsScreencast: deps.supportsScreencast,
      callRpc: (target, method, params, options) =>
        deps.callRpc<RuntimeStatus>(
          target,
          method,
          params,
          passive ? { ...options, wake: false } : options
        )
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
        this.handleStreamClosed(token)
      }
    })
    try {
      const subscription = await openRemoteBrowserScreencastStream(
        deps.subscribeScreencast,
        {
          environmentId: target.environmentId,
          worktree: deps.getWorktreeSelector(),
          pageId,
          passive,
          viewportSize,
          deviceScaleFactor: deps.getDeviceScaleFactor()
        },
        {
          isCurrent: () => tokens.isCurrentStreamToken(token),
          onReady: (event) => {
            this.retryNotice = null
            this.liveness.markReady()
            this.recovery.onReady(event.browserPageId)
            this.deps.setStatus(REMOTE_BROWSER_STREAM_LIVE)
            admitsTabInfo.apply(event.tab)
            void deps.syncViewport(event.browserPageId).catch(() => {})
          },
          onEnded: () => this.handleStreamClosed(token),
          onFailed: (error) => this.handleStreamClosed(token, error),
          onFrame: (bytes) => {
            this.viewportUpdates.confirmFromFrame(token, bytes)
            deps.handleFrameBytes(token, bytes)
          },
          onViewportUpdated: (event) => this.viewportUpdates.confirmFromEvent(token, event),
          onViewportUpdateFailed: (event) => {
            if (this.viewportUpdates.failFromEvent(token, event)) {
              this.handleStreamClosed(token)
            }
          },
          ...deps.viewerEvents,
          hostContextMenus: this.hostContextMenus,
          onClosed: () =>
            this.handleStreamClosed(
              token,
              new RemoteRuntimeClientError('remote_runtime_unavailable', 'Connection closed')
            ),
          pagePrompts: new RemoteBrowserPagePrompts(deps)
        }
      )
      return { token, ...subscription }
    } catch (error) {
      if (!tokens.isCurrentStreamToken(token)) {
        return null
      }
      this.liveness.clear()
      tokens.releaseStreamToken()
      throw error
    }
  }

  private handleStreamClosed(token: RemoteBrowserStreamToken, error?: unknown): void {
    if (!this.tokens.isCurrentStreamToken(token)) {
      return
    }
    this.recovery.onDrop()
    if (this.liveness.settle()) {
      this.restartScheduler.reset()
    }
    const current = this.subscription
    this.subscription = null
    this.tokens.releaseStreamToken()
    this.viewportUpdates.reset()
    current?.unsubscribe()
    const operation = toOperationToken(token)
    if (!this.tokens.isCurrent(operation)) {
      return
    }
    this.reportStreamFailure(error, operation)
  }
}
