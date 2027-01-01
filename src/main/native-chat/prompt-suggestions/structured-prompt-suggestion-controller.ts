import { createHash, randomUUID } from 'node:crypto'
import type { AgentJournalPosition } from '#shared/agent-session/journal/agent-session-journal-types'
import { compareAgentJournalPositions } from '#shared/agent-session/journal/agent-session-journal-position'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import {
  extractUserMessagePlainText,
  isEligibleSuggestionTurn,
  isHumanPromptMessage
} from '#shared/native-chat/prompt-suggestions/prompt-suggestion-eligibility'
import type { PredictionReport } from '#shared/native-chat/prompt-suggestions/prompt-suggestion-predictor-config'
import { sanitizeSidecarPromptSuggestion } from '#shared/native-chat/prompt-suggestions/prompt-suggestion-prompt'
import type { JournalWriterCommit } from '../agent-session-journal/writing/journal-writer-changes'
import type { AgentSessionJournal } from '../agent-session-journal/store/journal-store'
import { reportPrediction } from './prediction-report'
import { predictionRoute } from './prediction-route'
import {
  preparePrediction,
  dispatchPrediction,
  WARM_PREFIX_LIFETIME_MS
} from './prompt-suggestion-dispatch'
import type { PredictionUsage } from './session-prediction'
import {
  readCommittedRootTurnEdge,
  SidecarConcurrencyLimiter,
  type CommittedTurn,
  type StructuredPromptSuggestionControllerDeps,
  type StructuredSidecarPromptSuggestionsHostHook
} from './structured-prompt-suggestion-wiring'

const MAX_CONCURRENT_PREDICTIONS = 2

function routeIdentity(record: AgentSessionRecord): string {
  return createHash('sha256')
    .update(
      JSON.stringify([
        record.provider,
        record.accountHome,
        record.options,
        record.lease.ownerProcess
      ])
    )
    .digest('hex')
}

type PendingTurn = {
  journal: AgentSessionJournal
  turn: CommittedTurn
  identity: string
  expires: number
}

type SessionPredictionState = {
  fence: number
  epoch: string
  position: AgentJournalPosition
  completed: boolean
  pending?: PendingTurn
  active?: AbortController
  published?: boolean
  coldRoute?: string
}

async function lastUserPrompt({ journal, turn }: PendingTurn, signal: AbortSignal) {
  if (!turn.userItemId) {
    return null
  }
  const message = await waitForPromiseWithSignal(journal.reads.itemBody(turn.userItemId), signal)
  return message?.kind === 'message' && isHumanPromptMessage(message)
    ? extractUserMessagePlainText(message)
    : null
}

async function idleAtTurn({ journal, turn }: PendingTurn, fence: number, signal: AbortSignal) {
  const count = journal.queuedMessages.waitingCount()
  if (count ?? (await journal.queuedMessages.list()).length) {
    return false
  }
  const status = await waitForPromiseWithSignal(journal.reads.statusState(fence), signal)
  const latest = status.latestRequest
  return (
    !status.owesWork &&
    !status.pendingPromptIds.length &&
    latest?.kind === 'turn' &&
    latest.id === turn.turnId &&
    latest.turnState === 'completed' &&
    latest.outcome === 'success'
  )
}

export class StructuredPromptSuggestionController implements StructuredSidecarPromptSuggestionsHostHook {
  private readonly readers = new Set<string>()
  private readonly states = new Map<string, SessionPredictionState>()
  private readonly limiter: SidecarConcurrencyLimiter
  private readonly stopSettingsWatch: (() => void) | undefined
  private disposed = false

  constructor(private readonly deps: StructuredPromptSuggestionControllerDeps) {
    this.limiter = new SidecarConcurrencyLimiter(deps.maxConcurrent ?? MAX_CONCURRENT_PREDICTIONS)
    let nativeEnabled = this.nativeEnabled()
    const policyKey = () => {
      const s = deps.getSettings()
      return createHash('sha256')
        .update(
          JSON.stringify([
            deps.isEnabled(),
            this.nativeEnabled(),
            s.nativeChatPredictionPolicy,
            s.nativeChatPromptSuggestionPredictor,
            s.disabledTuiAgents,
            s.agentCmdOverrides,
            s.agentDefaultEnv,
            predictionRoute(s)
          ])
        )
        .digest('hex')
    }
    let previous = policyKey()
    this.stopSettingsWatch =
      deps.onSettingsChanged?.(() => {
        const next = policyKey()
        if (this.disposed || previous === next) {
          return
        }
        previous = next
        if (nativeEnabled !== this.nativeEnabled()) {
          nativeEnabled = this.nativeEnabled()
          for (const id of this.readers) {
            deps.nativeInterest?.(id, nativeEnabled)
          }
          if (!nativeEnabled) {
            deps.clearPromptSuggestions()
          }
        }
        for (const id of this.states.keys()) {
          this.cancelSession(id, nativeEnabled)
        }
      }) ?? undefined
  }

  nativeEnabled = () => this.deps.getSettings().nativeChatPromptSuggestions !== false
  invalidate = (sessionId: string) => this.cancelSession(sessionId, false)

  observeCommit = (
    sessionId: string,
    journal: AgentSessionJournal,
    commit: JournalWriterCommit | undefined
  ): void => {
    if (this.disposed) {
      return
    }
    if (commit?.queueWaitingCount) {
      this.cancelSession(sessionId)
    }
    const edge = readCommittedRootTurnEdge(commit)
    if (!edge || !commit) {
      return
    }
    const record = this.deps.getRecord(sessionId)
    if (!record || record.provider === 'claude') {
      return
    }
    const { turn, position } = edge
    const fence = record.lease.runtimeFence
    const epoch = commit.cursor.epoch
    let state = this.states.get(sessionId)
    const sameRun = state?.fence === fence && state.epoch === epoch
    const order = sameRun && state ? compareAgentJournalPositions(position, state.position) : 1
    if (order < 0) {
      return
    }
    if (!state || order > 0) {
      this.cancelSession(sessionId)
      state = {
        fence,
        epoch,
        position,
        completed: false,
        coldRoute: sameRun ? state?.coldRoute : undefined
      }
      this.states.set(sessionId, state)
    }
    if (state.completed || turn.state === 'running') {
      return
    }
    // A later revision, another reader or a settings change must never reopen this turn.
    state.completed = true
    if (
      !this.nativeEnabled() ||
      edge.recovered ||
      commit.queueWaitingCount ||
      !isEligibleSuggestionTurn(turn)
    ) {
      return
    }
    state.pending = {
      journal,
      turn,
      identity: routeIdentity(record),
      expires: Date.now() + WARM_PREFIX_LIFETIME_MS
    }
    this.startIfWanted(sessionId, state)
  }

  interestChanged = (sessionId: string, wanted: boolean): void => {
    if (this.disposed) {
      return
    }
    const state = this.states.get(sessionId)
    if (!wanted) {
      this.readers.delete(sessionId)
      if (state) {
        state.active?.abort()
        state.active = undefined
      }
      return
    }
    this.readers.add(sessionId)
    if (state) {
      this.startIfWanted(sessionId, state)
    }
  }

  forget = (sessionId: string): void => {
    this.cancelSession(sessionId)
    this.states.delete(sessionId)
  }

  dispose = (): void => {
    if (this.disposed) {
      return
    }
    this.disposed = true
    this.stopSettingsWatch?.()
    for (const id of this.states.keys()) {
      this.cancelSession(id, false)
    }
    this.states.clear()
    this.readers.clear()
    this.limiter.dispose()
  }

  private cancelSession(sessionId: string, clear = true): void {
    const state = this.states.get(sessionId)
    if (!state) {
      return
    }
    state.pending = undefined
    state.active?.abort()
    state.active = undefined
    const published = state.published
    state.published = false
    if (clear && published) {
      this.deps.publishPromptSuggestion(sessionId, null)
    }
  }

  private startIfWanted(sessionId: string, state: SessionPredictionState) {
    if (!state.pending || state.active || !this.nativeEnabled() || !this.readers.has(sessionId)) {
      return
    }
    if (state.pending.expires < Date.now()) {
      state.pending = undefined
      return
    }
    const abort = new AbortController()
    state.active = abort
    void this.runSample(sessionId, state, state.pending, abort)
  }

  private isCurrent(
    sessionId: string,
    state: SessionPredictionState,
    pending: PendingTurn,
    abort: AbortController
  ) {
    const { signal } = abort
    const { journal, identity } = pending
    const r = this.deps.getRecord(sessionId)
    return (
      !signal.aborted &&
      state.active === abort &&
      this.nativeEnabled() &&
      r?.lease.runtimeFence === state.fence &&
      routeIdentity(r) === identity &&
      !journal.queuedMessages.waitingCount() &&
      !this.deps.hasChildWorkOpen(sessionId)
    )
  }

  private async runSample(
    sessionId: string,
    state: SessionPredictionState,
    pending: PendingTurn,
    abort: AbortController
  ): Promise<void> {
    const { journal, turn, identity } = pending
    const { turnId } = turn
    const { signal } = abort
    const current = () => this.isCurrent(sessionId, state, pending, abort)
    const idle = async () =>
      current() && (await idleAtTurn(pending, state.fence, signal)) && current()
    let slotHeld = false
    let usage: PredictionUsage | undefined
    let report: PredictionReport | undefined
    const start = Date.now()
    const finish = (status: PredictionReport['status']) => {
      if (report) {
        reportPrediction({ ...report, status, elapsedMs: Date.now() - start }, usage)
      }
    }
    try {
      const record = this.deps.getRecord(sessionId)
      if (!record || !current()) {
        return
      }
      const settings = this.deps.getSettings()
      const policy = settings.nativeChatPredictionPolicy
      const extra = this.deps.isEnabled()
      const allowSession = extra && policy?.currentAgent !== false
      const codex = record.provider === 'codex'
      if (extra || codex) {
        await this.limiter.acquire(signal)
        slotHeld = true
        if (!current()) {
          return
        }
      }
      const capability = await this.deps.predictionCapability?.({
        sessionId,
        turnId,
        fence: state.fence,
        model: record.options?.model,
        requestedAt: turn.requestedAt,
        allowSession,
        signal
      })
      if (!current() || ((!extra || codex) && capability?.kind !== 'native')) {
        return
      }
      if (capability?.kind === 'blocked') {
        reportPrediction({ agent: record.provider, source: 'session', status: 'unsupported' })
        return
      }
      const prompt = await lastUserPrompt(pending, signal)
      if (!prompt || !current()) {
        return
      }
      const plan = await preparePrediction(
        {
          deps: this.deps,
          record,
          settings,
          allowSession,
          turnId,
          journal,
          signal,
          current
        },
        capability
      )
      if (!plan || !current()) {
        return
      }
      report = plan.report
      if (plan.kind === 'skip') {
        finish(report.status)
        return
      }
      const available = () => current() && (!capability || capability.current())
      if (!(await idle()) || !available() || pending.expires < Date.now()) {
        return
      }
      // Only a queued, unsubmitted turn may resume when a reader returns.
      state.pending = undefined
      const result = await dispatchPrediction(plan, signal, identity, state.coldRoute)
      usage = result.usage
      report.actual = result.actual
      if (!current() || result.status !== 'ok') {
        finish(result.status === 'ok' ? 'cancelled' : result.status)
        return
      }
      if (result.coldRoute) {
        state.coldRoute = result.coldRoute
      }
      const suggestion = sanitizeSidecarPromptSuggestion(result.text, {
        lastUserPrompt: prompt
      })
      if (!suggestion) {
        finish('empty')
        return
      }
      if (!(await idle()) || !available()) {
        finish('cancelled')
        return
      }
      state.published = true
      this.deps.publishPromptSuggestion(sessionId, { id: randomUUID(), text: suggestion })
      finish('suggestion')
    } catch {
      finish(signal.aborted ? 'cancelled' : 'failed')
      if (!signal.aborted && !this.disposed) {
        this.deps.logger?.warn('Prompt suggestion failed', { scope: 'prompt-suggestion-sidecar' })
      }
    } finally {
      if (state.active === abort) {
        state.active = undefined
        state.pending = undefined
      }
      if (slotHeld) {
        this.limiter.release()
      }
    }
  }
}
