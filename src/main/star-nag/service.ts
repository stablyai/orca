import { BrowserWindow, ipcMain } from 'electron'
import { mainWindow } from '../window/app-window-registry'
import { secondaryRunRecorder, watchSecondaryRunRecorder } from './secondary-run-recorder'
import type { IpcHandleRegistrar } from '../ipc/lazy-ipc-handle-group'
import { STAR_NAG_INITIAL_THRESHOLD } from '../../shared/feature-education/star-nag/star-nag-threshold'
import { checkOrcaStarred } from '../github/client/fetch/orca-star'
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
import { deferAfterStarNagWebHandoff } from './web-handoff'
import { runStarNagDirectStarAttempt } from './direct-star-attempt'
import { ensureStarNagBaseline, shouldShowStarNagThresholdPrompt } from './threshold-trigger'
import { isUpstreamStarPromptEnabled } from '../../shared/upstream-services'

const STAR_NAG_COOLDOWN_DAYS = 3
const STAR_NAG_COOLDOWN_MS = STAR_NAG_COOLDOWN_DAYS * 24 * 60 * 60 * 1000

export class StarNagService {
  private disposeStatsListener: (() => void) | null = null
  private stopWatchingRecorder: (() => void) | null = null
  private promptVisible = false
  private evaluating = false
  private pendingForceShow = false
  private promptSession: StarNagPromptSession | null = null
  private agentValueMoment: StarNagAgentValueMoment

  constructor(
    private store: Store,
    private stats: StatsCollector
  ) {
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

  registerIpcHandlers(ipc: IpcHandleRegistrar = ipcMain): void {
    ipc.handle('star-nag:dismiss', () => this.dismiss())
    ipc.handle('star-nag:later', () => this.defer('later'))
    ipc.handle('star-nag:complete', () => this.markCompleted())
    ipc.handle('star-nag:disable', () => this.disable())
    ipc.handle('star-nag:openWeb', () => this.openWeb())
    ipc.handle('star-nag:starOrca', () => this.starOrcaFromNag())
    ipc.handle('star-nag:forceShow', () => this.forceShow())
    ipc.handle('star-nag:watchRecorder', (event) => {
      if (!this.agentValueMoment.needsMoreRuns()) {
        return
      }
      this.stopWatchingRecorder ??= watchSecondaryRunRecorder(() => this.stopRecorder())
      if (secondaryRunRecorder()?.webContentsId === event.sender.id) {
        event.sender.send('star-nag:recorderChanged', true)
      }
    })
    ipc.handle('star-nag:agentValueMoment', (event, count: number = 1) =>
      this.prepareAgentValueMoment(event.sender.id, count)
    )
    ipc.handle('star-nag:showAgentValueMoment', (event) => {
      if (event.sender.id === mainWindow()?.webContents.id) {
        this.showPreparedAgentValueMoment()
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
    const win = mainWindow()
    if (!isUpstreamStarPromptEnabled() || !win || win.isDestroyed()) {
      this.promptVisible = false
      this.promptSession = null
      return false
    }
    this.promptSession = createStarNagPromptContext(this.store, this.stats, source, mode)
    this.promptVisible = true
    win.webContents.send('star-nag:show', { mode })
    this.trackOutcome('shown')
    logStarNagConsoleEvent(this.store, this.stats, 'star_nag_shown', source)
    return true
  }

  private broadcastHide(): void {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) {
        win.webContents.send('star-nag:hide')
      }
    }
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
    const primary = mainWindow()
    if (primary?.webContents.id === senderId) {
      return this.agentValueMoment.prepare(count)
    }
    if (secondaryRunRecorder()?.webContentsId === senderId) {
      this.agentValueMoment.recordWithoutPrompt(count)
    }
    return { status: 'skipped' }
  }

  private showPreparedAgentValueMoment(): void {
    // Renderer rechecks idle/not-typing after the slow gh probe before showing.
    this.agentValueMoment.showPrepared()
  }

  private clearPrompt(): void {
    this.promptVisible = false
    this.promptSession = null
    this.broadcastHide()
  }

  /** Keep legacy threshold fields coherent for old builds/dashboards while applying cross-version dismissal cooldown. */
  private dismiss(): void {
    this.defer('dismissed')
  }

  private defer(outcome: Extract<StarNagOutcome, 'dismissed' | 'later'>): void {
    const session = this.promptSession
    if (!session) {
      this.promptVisible = false
      return
    }
    const ui = this.store.getUI()
    const threshold = ui.starNagNextThreshold ?? STAR_NAG_INITIAL_THRESHOLD
    const nextThreshold = threshold * 2
    this.trackOutcome(outcome, { nextThreshold, cooldownDays: STAR_NAG_COOLDOWN_DAYS })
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
    this.trackOutcome('disabled')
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
    this.pendingForceShow = false
    this.stopRecorder()
    this.agentValueMoment.clear()
    this.clearPrompt()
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
