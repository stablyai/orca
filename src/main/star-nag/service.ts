import type { IpcHandleRegistrar } from '../ipc/lazy-ipc-handle-group'
import { STAR_NAG_INITIAL_THRESHOLD } from '../../shared/feature-education/star-nag/star-nag-threshold'
import { checkOrcaStarred, starOrca } from '../github/client/fetch/orca-star'
import type { Store } from '../persistence/loading-store/store'
import type { StatsCollector } from '../stats/collector'
import { track } from '../telemetry/client'
import type {
  StarNagOutcome,
  StarNagPromptMode,
  StarNagPromptSource
} from '../../shared/telemetry/star-nag-telemetry'
import { type StarNagPromptSession, trackStarNagSessionOutcome } from './prompt-session-telemetry'
import { createStarNagPromptContext } from './prompt-context'
import { logStarNagConsoleEvent } from './console-events'
import { StarNagAgentValueMoment, type AgentValueMomentPreparation } from './agent-value-moment'
import { runStarNagDirectStarAttempt } from './direct-star-attempt'
import { ensureStarNagBaseline, shouldShowStarNagThresholdPrompt } from './threshold-trigger'

const STAR_NAG_COOLDOWN_DAYS = 3
const STAR_NAG_COOLDOWN_MS = STAR_NAG_COOLDOWN_DAYS * 24 * 60 * 60 * 1000

export type StarNagWindows = {
  primaryId(): number | undefined
  show(mode: StarNagPromptMode): boolean
  hide(): void
  recorderId(): number | undefined
  watchRecorder(stop: () => void): () => void
}

export class StarNagService {
  private disposeStatsListener: (() => void) | null = null
  private stopWatchingRecorder: (() => void) | null = null
  private promptVisible = false
  private evaluating = false
  private pendingForceShow = false
  private promptSession: StarNagPromptSession | null = null
  private agentValueMoment: StarNagAgentValueMoment

  private canRecover: boolean
  private saving: Promise<void> | null = null
  private recoveredAttempt: Promise<boolean> | null = null

  constructor(
    private store: Store,
    private stats: StatsCollector,
    private windows: StarNagWindows,
    private backend = false
  ) {
    this.canRecover = backend
    this.agentValueMoment = new StarNagAgentValueMoment({
      store,
      onRunLimitReached: () => this.stopRecorder(),
      isEvaluating: () => this.evaluating,
      setEvaluating: (value) => {
        this.evaluating = value
        if (!value) {
          this.flushPendingForceShow()
        }
      },
      isPromptVisible: () => this.promptVisible,
      isCooldownActive: (deferredUntil) => this.isCooldownActive(deferredUntil),
      markCompleted: () => this.markCompleted(),
      trackAlreadyStarredSuppressed: () => this.trackAlreadyStarredSuppressed('agent_value_moment'),
      broadcastShow: (mode) => this.broadcastShow('agent_value_moment', mode)
    })
  }

  start(): void {
    ensureStarNagBaseline(this.store, this.stats)
    this.disposeStatsListener = this.stats.onAgentStarted((total) => {
      this.handleAgentSpawned(total)
    })
  }

  private stopRecorder(): void {
    this.stopWatchingRecorder?.()
    this.stopWatchingRecorder = null
  }

  stop(): void {
    this.stopRecorder()
    this.disposeStatsListener?.()
    this.disposeStatsListener = null
  }

  registerIpcHandlers(ipc: IpcHandleRegistrar): void {
    ipc.handle('star-nag:displayed', () => this.recordDisplayed())
    ipc.handle('star-nag:dismiss', () => this.dismiss())
    ipc.handle('star-nag:later', () => this.defer('later'))
    ipc.handle('star-nag:complete', () => this.completeAnswer())
    ipc.handle('star-nag:disable', () => this.disable())
    ipc.handle('star-nag:openWeb', () => this.openWeb())
    ipc.handle('star-nag:starOrca', () => this.starOrcaFromNag())
    ipc.handle('star-nag:forceShow', () => this.forceShow())
    ipc.handle('star-nag:watchRecorder', (event) => {
      if (!this.agentValueMoment.needsMoreRuns()) {
        return
      }
      this.stopWatchingRecorder ??= this.windows.watchRecorder(() => this.stopRecorder())
      if (this.windows.recorderId() === event.sender.id) {
        event.sender.send('star-nag:recorderChanged', true)
      }
    })
    ipc.handle('star-nag:agentValueMoment', (event, count: number = 1) =>
      this.prepareAgentValueMoment(event.sender.id, count)
    )
    ipc.handle('star-nag:showAgentValueMoment', (event) => {
      if (event.sender.id === this.windows.primaryId()) {
        return this.agentValueMoment.showPrepared()
      }
    })
  }

  private handleAgentSpawned(total: number): void {
    const allowed = shouldShowStarNagThresholdPrompt({
      store: this.store,
      stats: this.stats,
      total,
      promptVisible: this.promptVisible,
      evaluating: this.evaluating,
      isCooldownActive: (deferredUntil) => this.isCooldownActive(deferredUntil)
    })
    if (allowed) {
      void this.maybeShow('threshold')
    }
  }

  private async maybeShow(source: StarNagPromptSource): Promise<boolean> {
    if (this.promptVisible || this.evaluating) {
      return false
    }
    this.evaluating = true
    try {
      // Skip externally starred users; unknown gh state must retain browser fallback rather than a broken direct action.
      const starred = await checkOrcaStarred()
      if (
        this.backend &&
        (this.promptVisible || this.isCooldownActive(this.store.getUI().starNagDeferredUntil))
      ) {
        return false
      }
      if (this.store.getUI().starNagCompleted) {
        this.pendingForceShow = false
        return false
      }
      if (starred === null) {
        return this.broadcastShow(source, 'web')
      }
      if (starred) {
        this.trackAlreadyStarredSuppressed(source)
        // Persist permanent suppression for externally verified stars.
        this.markCompleted()
        return false
      }
      if (this.promptVisible) {
        return false
      }
      return this.broadcastShow(source, 'gh')
    } finally {
      this.evaluating = false
      this.flushPendingForceShow()
    }
  }

  private flushPendingForceShow(): void {
    if (!this.pendingForceShow || this.evaluating) {
      return
    }
    this.pendingForceShow = false
    if (!this.promptVisible) {
      this.broadcastShow('force_show', 'gh')
    }
  }

  private broadcastShow(source: StarNagPromptSource, mode: StarNagPromptMode): boolean {
    if (!this.windows.show(mode)) {
      this.promptVisible = false
      this.promptSession = null
      return false
    }
    this.promptSession = createStarNagPromptContext(this.store, this.stats, source, mode)
    this.promptVisible = true
    this.canRecover = false
    return true
  }

  /** The renderer's card can wait its turn for days, so a prompt counts as shown only from here. */
  private recordDisplayed(): void {
    const session = this.promptSession
    if (!session || session.shownTracked) {
      return
    }
    session.shownTracked = true
    this.trackOutcome('shown')
    logStarNagConsoleEvent(this.store, this.stats, 'star_nag_shown', session.source)
  }

  private trackOutcome(
    outcome: StarNagOutcome,
    options: { mode?: StarNagPromptMode; nextThreshold?: number; cooldownDays?: number } = {}
  ): void {
    const session = this.promptSession
    if (!session) {
      return
    }
    trackStarNagSessionOutcome(session, outcome, options)
  }

  private trackAlreadyStarredSuppressed(source: StarNagPromptSource): void {
    track('star_nag_outcome', {
      ...createStarNagPromptContext(this.store, this.stats, source, 'gh'),
      outcome: 'already_starred_suppressed'
    })
  }

  private async prepareAgentValueMoment(
    senderId: number,
    count: number
  ): Promise<AgentValueMomentPreparation> {
    if (!Number.isSafeInteger(count) || count < 1) {
      return { status: 'skipped' }
    }
    if (this.windows.primaryId() === senderId) {
      return this.agentValueMoment.prepare(count)
    }
    if (this.windows.recorderId() === senderId) {
      this.agentValueMoment.recordWithoutPrompt(count)
    }
    return { status: 'skipped' }
  }

  private clearPrompt(): void {
    this.promptVisible = false
    this.promptSession = null
    this.windows.hide()
  }

  private saveAnswer(): Promise<void> | void {
    if (!this.backend) {
      this.clearPrompt()
      return
    }
    this.promptVisible = true
    this.pendingForceShow = false
    const saving = this.store
      .flushPendingOrThrowAsync({ drainToStableGeneration: false, trackedOnly: true })
      .then(() => {
        if (this.saving === saving) {
          this.canRecover = false
          this.clearPrompt()
        }
      })
      .finally(() => {
        if (this.saving === saving) {
          this.saving = null
        }
      })
    this.saving = saving
    return saving
  }

  /** Keep legacy threshold fields coherent for old builds/dashboards while applying cross-version dismissal cooldown. */
  private dismiss(): Promise<void> | void {
    return this.defer('dismissed')
  }

  private defer(outcome: Extract<StarNagOutcome, 'dismissed' | 'later'>): Promise<void> | void {
    if (this.saving) {
      return this.saving
    }
    const session = this.promptSession
    if (!session && !this.canRecover) {
      return
    }
    const ui = this.store.getUI()
    const threshold = ui.starNagNextThreshold ?? STAR_NAG_INITIAL_THRESHOLD
    const nextThreshold = threshold * 2
    this.trackOutcome(outcome, { nextThreshold, cooldownDays: STAR_NAG_COOLDOWN_DAYS })
    if (session) {
      logStarNagConsoleEvent(
        this.store,
        this.stats,
        outcome === 'later' ? 'star_nag_later' : 'star_nag_dismissed',
        session.source,
        nextThreshold
      )
    }
    this.store.updateUI({
      starNagNextThreshold: nextThreshold,
      starNagBaselineAgents: this.stats.getTotalAgentsSpawned(),
      starNagDeferredUntil: Date.now() + STAR_NAG_COOLDOWN_MS
    })
    return this.saveAnswer()
  }

  private disable(): Promise<void> | void {
    this.trackOutcome('disabled')
    return this.completeAnswer()
  }

  private openWeb(): Promise<void> | void {
    const session = this.promptSession
    if (!session && !this.canRecover) {
      return this.saving ?? undefined
    }
    if (session && !session.openedRepoTracked) {
      session.openedRepoTracked = true
      trackStarNagSessionOutcome(session, 'opened_repo', { mode: 'web' })
    }
    // Without gh a star made in the browser can't be verified, so asking again would never end.
    return this.completeAnswer()
  }

  private async starOrcaFromNag(): Promise<boolean> {
    const session = this.promptSession
    if (!session) {
      if (!this.canRecover) {
        return false
      }
      this.promptVisible = true
      this.recoveredAttempt ??= this.runStarOrcaAttempt(null).finally(() => {
        this.recoveredAttempt = null
      })
      return this.recoveredAttempt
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

  private async runStarOrcaAttempt(session: StarNagPromptSession | null): Promise<boolean> {
    const starred = session ? await runStarNagDirectStarAttempt(session) : await starOrca()
    if (starred) {
      await this.completeAnswer()
    }
    return starred
  }

  private completeAnswer(): Promise<void> | void {
    this.setCompleted()
    return this.saveAnswer()
  }

  private markCompleted(): void {
    this.setCompleted()
    this.canRecover = false
    this.clearPrompt()
  }

  private setCompleted(): void {
    this.store.updateUI({ starNagCompleted: true, starNagDeferredUntil: null })
    this.pendingForceShow = false
    this.stopRecorder()
    this.agentValueMoment.clear()
  }

  private isCooldownActive(deferredUntil: number | null | undefined): boolean {
    return typeof deferredUntil === 'number' && deferredUntil > Date.now()
  }

  private forceShow(): void {
    if (this.promptVisible) {
      return
    }
    if (this.evaluating) {
      this.pendingForceShow = true
      return
    }
    this.broadcastShow('force_show', 'gh')
  }
}
