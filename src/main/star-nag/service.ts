import { ipcMain, type WebContents } from 'electron'
import type { IpcHandleRegistrar } from '../ipc/lazy-ipc-handle-group'
import { STAR_NAG_INITIAL_THRESHOLD } from '../../shared/feature-education/star-nag/star-nag-threshold'
import { checkOrcaStarred } from '../github/client/fetch/orca-star'
import type { Store } from '../persistence/loading-store/store'
import type { StatsCollector } from '../stats/collector'
import type {
  StarNagOutcome,
  StarNagPromptMode,
  StarNagPromptSource
} from '../../shared/telemetry/star-nag-telemetry'
import { type StarNagPromptSession, trackStarNagSessionOutcome } from './prompt-session-telemetry'
import { createStarNagPromptContext, trackStarNagAlreadyStarredSuppressed } from './prompt-context'
import {
  broadcastStarNagHide,
  sendStarNagPrompt,
  type StarNagPromptDelivery,
  type StarNagSurface
} from './prompt-delivery'
import { logStarNagConsoleEvent } from './console-events'
import { StarNagAgentValueMoment } from './agent-value-moment'
import { deferAfterStarNagWebHandoff } from './web-handoff'
import { runStarNagDirectStarAttempt } from './direct-star-attempt'
import { handleStarNagOnboardingCompleted } from './onboarding-completed'
import {
  ensureStarNagBaseline,
  isStarNagCooldownActive,
  shouldShowStarNagThresholdPrompt
} from './threshold-trigger'

const STAR_NAG_COOLDOWN_DAYS = 3
const STAR_NAG_COOLDOWN_MS = STAR_NAG_COOLDOWN_DAYS * 24 * 60 * 60 * 1000

export class StarNagService {
  private disposeStatsListener: (() => void) | null = null
  private delivery: StarNagPromptDelivery | null = null
  // Serialize evaluation across rapid spawns while the first gh check is pending.
  private evaluating = false
  private pendingForceShow = false
  private pendingOnboardingCompleted = false
  // Dismissal backoff/telemetry must use delivered prompt context, not later thresholds or sources.
  private promptSession: StarNagPromptSession | null = null
  // Names each broadcast prompt, so a window that could not put one on screen hands back only that one.
  private lastPromptId = 0
  private agentValueMoment: StarNagAgentValueMoment

  constructor(
    private readonly store: Store,
    private readonly stats: StatsCollector
  ) {
    this.agentValueMoment = new StarNagAgentValueMoment({
      store,
      isEvaluating: () => this.evaluating,
      setEvaluating: (value) => {
        this.setEvaluating(value)
      },
      isPromptVisible: () => this.promptSession !== null,
      isCooldownActive: isStarNagCooldownActive,
      markCompleted: () => this.markCompleted(),
      trackAlreadyStarredSuppressed: () =>
        trackStarNagAlreadyStarredSuppressed(this.store, this.stats, 'agent_value_moment')
    })
  }

  start(): void {
    ensureStarNagBaseline(this.store, this.stats)
    this.disposeStatsListener = this.stats.onAgentStarted((total) => this.handleAgentSpawned(total))
  }

  stop(): void {
    this.disposeStatsListener?.()
    this.disposeStatsListener = null
    this.clearPrompt()
  }

  registerIpcHandlers(ipc: IpcHandleRegistrar = ipcMain): void {
    ipc.handle('star-nag:dismiss', () => this.defer('dismissed'))
    ipc.handle('star-nag:later', () => this.defer('later'))
    ipc.handle('star-nag:complete', () => this.markCompleted())
    ipc.handle('star-nag:disable', () => this.disable())
    ipc.handle('star-nag:openWeb', () => this.openWeb())
    ipc.handle('star-nag:starOrca', () => this.starOrcaFromNag())
    ipc.handle('star-nag:forceShow', () => this.forceShow())
    ipc.handle('star-nag:agentValueMoment', () => this.agentValueMoment.prepare())
    ipc.handle('star-nag:showAgentValueMoment', ({ sender }) =>
      this.agentValueMoment.showPrepared((mode) =>
        this.broadcastShow('agent_value_moment', mode, 'card', sender)
      )
    )
    ipc.handle('star-nag:onboardingCompleted', () => this.onboardingCompleted())
    ipc.handle('star-nag:releaseUnshown', ({ sender }, promptId: unknown) =>
      this.retirePrompt(sender, promptId)
    )
    ipc.handle('star-nag:presented', ({ sender }, promptId: unknown) => {
      if (
        this.ownsPrompt(sender, promptId) &&
        this.promptSession?.source === 'agent_value_moment'
      ) {
        this.agentValueMoment.presented()
      }
    })
  }

  private handleAgentSpawned(total: number): void {
    if (
      !shouldShowStarNagThresholdPrompt({
        store: this.store,
        stats: this.stats,
        total,
        promptVisible: this.promptSession !== null,
        evaluating: this.evaluating,
        isCooldownActive: isStarNagCooldownActive
      })
    ) {
      return
    }
    void this.maybeShow('threshold')
  }

  private async maybeShow(
    source: StarNagPromptSource,
    surface: StarNagSurface = 'card'
  ): Promise<boolean> {
    if (this.promptSession || this.evaluating) {
      return false
    }
    this.setEvaluating(true)
    try {
      // Skip externally starred users; unknown gh state must retain browser fallback rather than a broken direct action.
      const starred = await checkOrcaStarred()
      if (this.store.getUI().starNagCompleted) {
        this.pendingForceShow = false
        return false
      }
      if (starred === null) {
        return this.broadcastShow(source, 'web', surface)
      }
      if (starred) {
        trackStarNagAlreadyStarredSuppressed(this.store, this.stats, source)
        // Persist permanent suppression for externally verified stars.
        this.markCompleted()
        return false
      }
      if (this.promptSession) {
        return false
      }
      return this.broadcastShow(source, 'gh', surface)
    } finally {
      this.setEvaluating(false)
      this.flushPendingForceShow()
    }
  }

  private setEvaluating(value: boolean): void {
    this.evaluating = value
    if (!value) {
      this.flushPendingOnboardingCompleted()
    }
  }

  private flushPendingForceShow(): void {
    if (this.pendingForceShow && !this.evaluating) {
      this.pendingForceShow = false
      this.forceShow()
    }
  }

  private flushPendingOnboardingCompleted(): void {
    if (!this.pendingOnboardingCompleted || this.evaluating) {
      return
    }
    this.pendingOnboardingCompleted = false
    void this.onboardingCompleted()
  }

  private broadcastShow(
    source: StarNagPromptSource,
    mode: StarNagPromptMode,
    surface: StarNagSurface = 'card',
    target?: WebContents
  ): boolean {
    const promptId = ++this.lastPromptId
    const delivery = sendStarNagPrompt({ mode, surface, promptId }, target, (owner) =>
      this.retirePrompt(owner, promptId)
    )
    if (!delivery) {
      return false
    }
    this.delivery = delivery
    this.promptSession = createStarNagPromptContext(this.store, this.stats, source, mode)
    trackStarNagSessionOutcome(this.promptSession, 'shown')
    logStarNagConsoleEvent(this.store, this.stats, 'star_nag_shown', source)
    return true
  }

  private async onboardingCompleted(): Promise<void> {
    await handleStarNagOnboardingCompleted({
      store: this.store,
      isCooldownActive: isStarNagCooldownActive,
      isEvaluating: () => this.evaluating,
      queueAfterEvaluation: () => {
        this.pendingOnboardingCompleted = true
      },
      isPromptVisible: () => this.promptSession !== null,
      clearVisiblePrompt: () => this.clearVisiblePromptForOnboarding(),
      showToast: () => this.maybeShow('onboarding_completed', 'toast')
    })
  }

  private clearVisiblePromptForOnboarding(): void {
    // Onboarding completion outranks a threshold prompt potentially hidden behind the wizard.
    this.clearPrompt()
    this.agentValueMoment.clear()
    broadcastStarNagHide()
  }

  /** A lost owner or failed load lets a later trigger ask again without applying a cooldown. */
  private retirePrompt(owner: WebContents, promptId: unknown): void {
    if (this.ownsPrompt(owner, promptId)) {
      this.clearPrompt()
    }
  }

  private ownsPrompt(owner: WebContents, promptId: unknown): boolean {
    return this.delivery?.owner === owner && promptId === this.lastPromptId
  }

  private clearPrompt(): void {
    this.delivery?.unwatch()
    this.delivery = null
    if (this.promptSession?.source === 'agent_value_moment') {
      this.agentValueMoment.clear()
    }
    this.promptSession = null
  }

  /** Keep legacy threshold fields coherent for old builds/dashboards while applying cross-version dismissal cooldown. */
  private defer(outcome: Extract<StarNagOutcome, 'dismissed' | 'later'>): void {
    const session = this.promptSession
    if (!session) {
      return
    }
    const ui = this.store.getUI()
    const threshold = ui.starNagNextThreshold ?? STAR_NAG_INITIAL_THRESHOLD
    const nextThreshold = threshold * 2
    trackStarNagSessionOutcome(session, outcome, {
      nextThreshold,
      cooldownDays: STAR_NAG_COOLDOWN_DAYS
    })
    logStarNagConsoleEvent(
      this.store,
      this.stats,
      outcome === 'later' ? 'star_nag_later' : 'star_nag_dismissed',
      session.source,
      nextThreshold
    )
    this.store.updateUI({
      starNagNextThreshold: nextThreshold,
      starNagBaselineAgents: this.stats.getTotalAgentsSpawned(),
      starNagDeferredUntil: Date.now() + STAR_NAG_COOLDOWN_MS
    })
    this.clearPrompt()
  }

  private disable(): void {
    if (this.promptSession) {
      trackStarNagSessionOutcome(this.promptSession, 'disabled')
    }
    this.markCompleted()
  }

  private openWeb(): void {
    const session = this.promptSession
    if (!session || session.openedRepoTracked) {
      return
    }
    session.openedRepoTracked = true
    trackStarNagSessionOutcome(session, 'opened_repo', { mode: 'web' })
    // Browser handoff is not verified success; apply cooldown without marking completed.
    deferAfterStarNagWebHandoff(this.store, this.stats, STAR_NAG_COOLDOWN_MS)
    this.clearPrompt()
  }

  private async starOrcaFromNag(): Promise<boolean> {
    const session = this.promptSession
    if (!session) {
      return false
    }
    if (session.starAttemptPromise) {
      return session.starAttemptPromise
    }
    const attempt = this.runStarOrcaAttempt(session)
    session.starAttemptPromise = attempt
    try {
      return await attempt
    } finally {
      if (this.promptSession === session) {
        delete session.starAttemptPromise
      }
    }
  }

  private async runStarOrcaAttempt(session: StarNagPromptSession): Promise<boolean> {
    const starred = await runStarNagDirectStarAttempt(session)
    if (starred) {
      this.markCompleted()
    }
    return starred
  }

  private markCompleted(): void {
    this.store.updateUI({ starNagCompleted: true, starNagDeferredUntil: null })
    this.clearPrompt()
    this.pendingForceShow = false
    this.pendingOnboardingCompleted = false
    this.agentValueMoment.clear()
  }

  private forceShow(): void {
    if (this.promptSession) {
      return
    }
    if (this.evaluating) {
      this.pendingForceShow = true
      return
    }
    this.broadcastShow('force_show', 'gh')
  }
}
