import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'
import {
  isEligibleSidecarSuggestionTurn,
  providerUsesSidecarPromptSuggestions
} from '../../../shared/native-chat/prompt-suggestions/prompt-suggestion-eligibility'
import { nativeChatShowsPromptSuggestions } from '#shared/native-chat/settings/native-chat-appearance-settings'
import type { JournalWriterCommit } from '../agent-session-journal/writing/journal-writer-changes'
import type { AgentSessionJournal } from '../agent-session-journal/store/journal-store'
import { readAndCompilePromptSuggestionContext } from './prompt-suggestion-context-compiler'
import { runSidecarPromptSuggestion } from './prompt-suggestion-sidecar-runner'
import {
  readCommittedRootTurnEdge,
  rememberSampledTurn,
  SidecarConcurrencyLimiter,
  type CommittedTurn,
  type StructuredPromptSuggestionControllerDeps,
  type StructuredSidecarPromptSuggestionsHostHook
} from './structured-prompt-suggestion-wiring'

const MAX_CONCURRENT_PREDICTIONS = 2

type SessionPredictionState = {
  sourceTurnId: string | null
  activeTurn: CommittedTurn | null
  unreadTurn: CommittedTurn | null
  sampledTurnIds: Set<string>
  hasPublished: boolean
  abort: AbortController | null
  journal: AgentSessionJournal | null
}

/**
 * Generates sidecar next-prompt suggestions for ACP and other non-native structured agents.
 * Reader-interest gated, at most one prediction per completed turn, cancelled on new turns or close.
 */
export class StructuredPromptSuggestionController implements StructuredSidecarPromptSuggestionsHostHook {
  private readonly readers = new Set<string>()
  private readonly states = new Map<string, SessionPredictionState>()
  private readonly limiter: SidecarConcurrencyLimiter
  private readonly stopSettingsWatch: (() => void) | undefined
  private disposed = false

  constructor(private readonly deps: StructuredPromptSuggestionControllerDeps) {
    this.limiter = new SidecarConcurrencyLimiter(deps.maxConcurrent ?? MAX_CONCURRENT_PREDICTIONS)
    this.stopSettingsWatch =
      deps.onSettingsChanged?.(() => {
        if (this.disposed) {
          return
        }
        for (const [sessionId, state] of this.states) {
          const record = this.deps.getRecord(sessionId)
          if (record && this.sessionSidecarEnabled(sessionId, record.provider)) {
            continue
          }
          this.cancelSession(sessionId, state.hasPublished)
        }
      }) ?? undefined
  }

  observeCommit = (
    sessionId: string,
    journal: AgentSessionJournal,
    commit: JournalWriterCommit | undefined
  ): void => {
    if (this.disposed) {
      return
    }
    const record = this.deps.getRecord(sessionId)
    const existingState = this.states.get(sessionId)
    const enabled = record ? this.sessionSidecarEnabled(sessionId, record.provider) : false
    if (!enabled && !existingState) {
      return
    }
    if (!record) {
      return
    }
    if (!this.sessionSidecarApplies(sessionId, record.provider)) {
      if (existingState) {
        this.cancelSession(sessionId, existingState.hasPublished)
      }
      return
    }
    const edge = readCommittedRootTurnEdge(commit)
    if (edge.kind === 'running') {
      this.cancelSession(sessionId, true)
      return
    }
    if (edge.kind !== 'completed' || edge.recovered || !enabled) {
      return
    }
    const state = this.stateFor(sessionId)
    state.journal = journal
    if (state.sampledTurnIds.has(edge.turnId)) {
      return
    }
    if (!this.readers.has(sessionId)) {
      state.unreadTurn = edge.turn
      return
    }
    this.startSampling(sessionId, journal, state, edge.turn)
  }

  interestChanged = (sessionId: string, wanted: boolean): void => {
    if (this.disposed) {
      return
    }
    if (!wanted) {
      this.readers.delete(sessionId)
      const state = this.states.get(sessionId)
      if (state?.abort) {
        const deferred = state.activeTurn
        state.abort.abort()
        state.abort = null
        state.sourceTurnId = null
        state.activeTurn = null
        if (deferred && !state.hasPublished) {
          state.unreadTurn = deferred
          state.sampledTurnIds.delete(deferred.turnId)
        }
      }
      return
    }
    this.readers.add(sessionId)
    const state = this.states.get(sessionId)
    if (!state?.unreadTurn || !state.journal) {
      return
    }
    const record = this.deps.getRecord(sessionId)
    if (!record || !this.sessionSidecarApplies(sessionId, record.provider)) {
      state.unreadTurn = null
      return
    }
    if (!this.sessionSidecarEnabled(sessionId, record.provider)) {
      return
    }
    const turn = state.unreadTurn
    if (state.sampledTurnIds.has(turn.turnId)) {
      state.unreadTurn = null
      return
    }
    state.unreadTurn = null
    this.startSampling(sessionId, state.journal, state, turn)
  }

  forget = (sessionId: string): void => {
    this.cancelSession(sessionId, Boolean(this.states.get(sessionId)?.hasPublished))
    this.states.delete(sessionId)
  }

  dispose = (): void => {
    if (this.disposed) {
      return
    }
    this.disposed = true
    this.stopSettingsWatch?.()
    for (const sessionId of this.states.keys()) {
      this.cancelSession(sessionId, false)
    }
    this.states.clear()
    this.readers.clear()
    this.limiter.dispose()
  }

  /** Whether this provider may use the sidecar at all for the session's running process. */
  private sessionSidecarApplies(sessionId: string, provider: string): boolean {
    return (
      providerUsesSidecarPromptSuggestions(provider) ||
      this.deps.nativePromptSuggestions?.(sessionId) === false
    )
  }

  /** A non-native provider needs the opt-in fallback setting; a Claude process started without native suggestions fills in while the setting allows suggestions. */
  private sessionSidecarEnabled(sessionId: string, provider: string): boolean {
    if (providerUsesSidecarPromptSuggestions(provider)) {
      return this.deps.isEnabled()
    }
    return (
      this.deps.nativePromptSuggestions?.(sessionId) === false &&
      nativeChatShowsPromptSuggestions(this.deps.getSettings())
    )
  }

  private stateFor(sessionId: string): SessionPredictionState {
    let state = this.states.get(sessionId)
    if (!state) {
      state = {
        sourceTurnId: null,
        activeTurn: null,
        unreadTurn: null,
        sampledTurnIds: new Set(),
        hasPublished: false,
        abort: null,
        journal: null
      }
      this.states.set(sessionId, state)
    }
    return state
  }

  private cancelSession(sessionId: string, publishClear: boolean): void {
    const state = this.states.get(sessionId)
    const shouldClear =
      publishClear && Boolean(state && (state.hasPublished || state.sourceTurnId !== null))
    if (state) {
      state.sourceTurnId = null
      state.activeTurn = null
      state.unreadTurn = null
      state.hasPublished = false
      state.abort?.abort()
      state.abort = null
    }
    if (shouldClear) {
      this.deps.publishPromptSuggestion(sessionId, null)
    }
  }

  private startSampling(
    sessionId: string,
    journal: AgentSessionJournal,
    state: SessionPredictionState,
    turn: CommittedTurn
  ): void {
    state.abort?.abort()
    const abort = new AbortController()
    state.abort = abort
    state.sourceTurnId = turn.turnId
    state.activeTurn = turn
    state.unreadTurn = null
    rememberSampledTurn(state.sampledTurnIds, turn.turnId)
    void this.runSample(sessionId, journal, state, turn, abort)
  }

  private async runSample(
    sessionId: string,
    journal: AgentSessionJournal,
    state: SessionPredictionState,
    turn: CommittedTurn,
    abort: AbortController
  ): Promise<void> {
    const turnId = turn.turnId
    const provider = this.deps.getRecord(sessionId)?.provider
    const stillCurrent = (): boolean =>
      !this.disposed &&
      !abort.signal.aborted &&
      provider !== undefined &&
      this.sessionSidecarEnabled(sessionId, provider) &&
      this.readers.has(sessionId) &&
      state.sourceTurnId === turnId

    let slotHeld = false
    try {
      await this.limiter.acquire(abort.signal)
      slotHeld = true
      if (!stillCurrent()) {
        return
      }
      const record = this.deps.getRecord(sessionId)
      if (!record || !this.sessionSidecarEnabled(sessionId, record.provider)) {
        return
      }
      const status = await waitForPromiseWithSignal(journal.reads.statusState(), abort.signal)
      const runningTurn = await journal.reads.runningTurn({ root: true, signal: abort.signal })
      if (runningTurn !== null || !stillCurrent()) {
        return
      }
      const rawUserItem = turn.userItemId
        ? await waitForPromiseWithSignal(journal.reads.itemBody(turn.userItemId), abort.signal)
        : null
      const userMessage = rawUserItem?.kind === 'message' ? rawUserItem : null
      if (
        !isEligibleSidecarSuggestionTurn({
          provider: record.provider,
          turn,
          userMessage,
          hasPendingInteraction: status.pendingPromptIds.length > 0,
          hasRunningBackgroundWork: this.deps.hasChildWorkOpen(sessionId),
          fallbackForNative: !providerUsesSidecarPromptSuggestions(record.provider)
        })
      ) {
        return
      }
      const compiled = await readAndCompilePromptSuggestionContext(journal.reads, {
        signal: abort.signal,
        ...(providerUsesSidecarPromptSuggestions(record.provider)
          ? {}
          : { allowAgentAuthoredPrompt: true })
      })
      if (!compiled || compiled.hasPendingInteraction || !stillCurrent()) {
        return
      }
      const cwd = await waitForPromiseWithSignal(
        this.deps.resolveWorkspacePath(record.location.workspaceId),
        abort.signal
      )
      if (!stillCurrent()) {
        return
      }
      const settings = this.deps.getSettings()
      const suggestionText = await runSidecarPromptSuggestion({
        record,
        cwd,
        stateDirectory: this.deps.stateDirectory,
        conversationStateXml: compiled.conversationStateXml,
        lastUserPrompt: compiled.lastUserPrompt,
        predictor: settings.nativeChatPromptSuggestionPredictor,
        settings,
        generateNativeText: this.deps.generateNativeText,
        agentEnvResolvers: this.deps.getAgentEnvResolvers?.(),
        logger: this.deps.logger,
        signal: abort.signal,
        shouldExecute: stillCurrent
      })
      if (!suggestionText || !stillCurrent()) {
        return
      }
      const latestRecord = this.deps.getRecord(sessionId)
      if (!latestRecord || latestRecord.provider !== record.provider) {
        return
      }
      const stillRunning = await journal.reads.runningTurn({ root: true, signal: abort.signal })
      if (stillRunning !== null || !stillCurrent()) {
        return
      }
      state.hasPublished = true
      this.deps.publishPromptSuggestion(sessionId, {
        id: `sidecar:${turnId}`,
        text: suggestionText
      })
    } catch (error) {
      if (!abort.signal.aborted && !this.disposed) {
        this.deps.logger?.warn('Sidecar prompt suggestion failed', {
          scope: 'prompt-suggestion-sidecar',
          sessionId,
          error
        })
      }
    } finally {
      if (state.abort === abort) {
        state.abort = null
        state.activeTurn = null
      }
      if (slotHeld) {
        this.limiter.release()
      }
    }
  }
}
