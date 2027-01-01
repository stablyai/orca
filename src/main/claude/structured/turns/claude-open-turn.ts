import {
  reportPrediction,
  startPredictionAttempt
} from '../../../native-chat/prompt-suggestions/prediction-report'
import type { AgentSessionContextUsage } from '#shared/agent-session/conversation-context/agent-session-context-usage'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '#shared/agent-session/journal/agent-session-journal-item-key'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalItemIdentity } from '#shared/agent-session/journal/agent-session-journal-identity'
import type { AgentJournalTurnScope } from '#shared/agent-session/journal/agent-session-journal-turn-scope'
import type { StructuredAgentSessionEventSink } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import { readPromptSuggestionText } from '../../../native-chat/agent-session-wire/publication/subscribers/agent-session-prompt-suggestion-text'
import {
  claudeCurrentTurnIdentity,
  claudeProviderResumedTurnTimingAnchor,
  claudeTurnLifecycleItem,
  type ClaudeCurrentTurn,
  type ClaudeTurnEnd
} from './claude-turn-lifecycle-item'
import type { ClaudeCommandTurn } from './claude-command-turn'
import {
  createClaudeTurnOpener,
  mergeClaudeOriginCalls,
  type ClaudeTurnOrigin,
  type ClaudeTurnSource
} from './claude-turn-opening'
import {
  claudeQuotaTurnEndResolution,
  refineClaudeQuotaTurnEnd
} from '../journal/claude-terminal-failure'
import { writeClaudeStopReadings, type ClaudeStopCheck } from '../../claude-stop-readings'
import {
  agentJournalTurnRowReservedBytes,
  writeAgentJournalTurnRow
} from '../../../native-chat/agent-session-timeline/agent-journal-turn-row-revision'
import type { JournalTimelineItemResolution } from '../../../native-chat/agent-session-journal/writing/journal-timeline-resolution'
import type { ClaudeUsageLimitEvidence } from '../journal/claude-usage-limits'
import type { ClaudeStartedSend } from '../claude-structured-dispatch-state'
import type { ClaudeStructuredSessionEvent } from '../lifecycle/claude-structured-session-event'

/** The ending a person's Stop at the write position would record instead. */
export type ClaudeStoppedTurnEnd = { check: ClaudeStopCheck; end: ClaudeTurnEnd }

function claudeTurnEndResolution(
  turn: ClaudeCurrentTurn,
  end: ClaudeTurnEnd,
  contextUsage: AgentSessionContextUsage | undefined,
  quotaEnd: boolean
): { resolution: JournalTimelineItemResolution; reservedBytes: number } {
  const item = claudeTurnLifecycleItem(turn, end)
  const write = { lifecycle: item.body, ...(contextUsage ? { contextUsage } : {}) }
  const target = { identity: item.identity }
  return {
    resolution: quotaEnd
      ? claudeQuotaTurnEndResolution(item.identity, write)
      : { kind: 'turn-row', target, write },
    reservedBytes: agentJournalTurnRowReservedBytes(target, write)
  }
}

type ClaudeOpenTurnDeps = {
  sink: StructuredAgentSessionEventSink
  /** The superseded turn's spawn calls get no announcement now. */
  turnSuperseded: () => void
  /** Ends what the ending turn left open, at the instant it ended; no later frame will. */
  endOpenWork: (sessionId: string | null, completedAt: number, settles?: boolean) => void
  onOpen?: (turn: ClaudeCurrentTurn) => void
  /** Fold any throttled mid-turn context reading into this turn's terminal revision. */
  takePendingContextUsage?: (
    identity: AgentJournalItemIdentity
  ) => AgentSessionContextUsage | undefined
  onContextUsagePersisted?: () => void
}

export class ClaudeOpenTurn {
  private current: ClaudeCurrentTurn | null = null
  usageLimitEvidence: ClaudeUsageLimitEvidence | null = null
  /** Block late output from reopening ended or failed turns until a send or a new provider cycle. */
  private reopenSuppressed = false
  /** Track root work since cycle init; background output may open a turn before that init. */
  private cycleWorkObserved = false
  /** Claude folds waiting sends into a running turn only after a tool result. */
  private cycleToolResultObserved = false
  private cycleTurn: ClaudeCurrentTurn | null = null
  /** Input choices follow actual work; correlation also includes API errors. */
  inputChoiceWorkObserved = false
  /** The ending of a step a steer cut short, until the steer's own cycle starts. */
  private steerHandoffEnd: ClaudeTurnEnd | null = null
  /** A turn cut by a steer spans two cycles, so a later echo cannot name its opener. */
  private steeredTurn: ClaudeCurrentTurn | null = null
  private startedSend: ClaudeStartedSend | null = null
  private readonly opener: ReturnType<typeof createClaudeTurnOpener>

  constructor(private readonly deps: ClaudeOpenTurnDeps) {
    this.opener = createClaudeTurnOpener({
      isTurnOpen: () => this.isOpen,
      isSuppressed: () => this.reopenSuppressed,
      startedSend: () => this.startedSend,
      open: (turn, observedAt) => {
        if (this.startedSend) {
          this.allowReopen()
        }
        this.open(turn, observedAt)
      }
    })
  }

  get usageLimitAttempt(): object | undefined {
    return this.current ?? undefined
  }

  get id(): string | null {
    return this.current?.turnId ?? null
  }

  get identity(): AgentJournalItemIdentity | null {
    return this.current ? claudeCurrentTurnIdentity(this.current) : null
  }

  get command(): ClaudeCommandTurn | null {
    return this.current?.command ?? null
  }

  /** Child rows share their parent turn's scope. */
  get turnScope(): AgentJournalTurnScope {
    const identity = this.identity
    return identity
      ? { kind: 'turn', turnItemId: agentJournalItemKey(identity) }
      : AGENT_JOURNAL_THREAD_SCOPE
  }

  get startedAt(): number | null {
    return this.current?.startedAt ?? null
  }

  get userItemId(): string | null {
    return this.current?.userItemId ?? null
  }

  get isOpen(): boolean {
    return this.current !== null
  }

  /** An open cycle with prior root work can fold a send; its first send remains the opener. */
  get openedInLiveProviderCycle(): boolean {
    return this.current !== null && this.cycleWorkObserved
  }

  get ownsLiveProviderCycle(): boolean {
    return this.current !== null && this.current === this.cycleTurn && this.cycleWorkObserved
  }

  confirmProviderCycle(): void {
    this.cycleTurn = this.current
  }

  /** An echo before any tool result names the send that opened the turn, not one folded into it. */
  anchorToOpeningSend(send: ClaudeStartedSend): void {
    const turn = this.current
    if (
      !turn ||
      turn.command ||
      turn.originTurnItemId ||
      turn === this.steeredTurn ||
      this.cycleToolResultObserved ||
      turn.userItemId !== claudeProviderResumedTurnTimingAnchor(turn.sessionId, turn.turnId)
    ) {
      return
    }
    turn.userItemId = agentJournalSubmissionKey(send.clientMessageId)
    turn.requestedAt = send.requestedAt
    this.publish(turn)
  }

  /** Reset per frame so send ownership cannot leak into later frames. */
  observeStartedSend(send: ClaudeStartedSend | null): void {
    this.startedSend = send
    if (send) {
      this.opener.clearOrigin()
    }
  }

  /** Stop or idle before the steer runs ends the turn as that step ended, not as completed. */
  holdForSteer(end: ClaudeTurnEnd): void {
    this.steerHandoffEnd = this.current ? end : null
    this.steeredTurn = this.current
  }

  observeProviderCycleStart(): void {
    this.steerHandoffEnd = null
    this.cycleTurn = null
    this.cycleWorkObserved = this.inputChoiceWorkObserved = this.reopenSuppressed = false
    this.cycleToolResultObserved = false
  }

  observeProviderCycleWork(): void {
    this.cycleWorkObserved = true
  }

  observeProviderCycleToolResult(): void {
    this.cycleToolResultObserved = true
  }

  /** Supersede the previous turn before opening another; a missing result must not leave old work live. */
  open(turn: ClaudeCurrentTurn, observedAt: number): void {
    this.startTurn(turn, observedAt)
    this.publish(turn)
    this.deps.sink.setActivity?.(null)
    // Every open clears, since a relaunch can leave the host holding the last process's guess.
    this.deps.sink.setPromptSuggestion?.(null)
  }

  /** The turn a kept agent was running when the last app quit: its row exists, so only its end is
   *  published, the replay continues it instead of opening another, and a follow-up steers it. */
  adoptKept(turn: ClaudeCurrentTurn): void {
    if (!this.current) {
      this.current = turn
      this.cycleTurn = turn
      this.cycleWorkObserved = this.inputChoiceWorkObserved = this.cycleToolResultObserved = true
    }
  }

  /** The host already wrote the command row; only publish its eventual end. */
  beginCommand(turn: ClaudeCurrentTurn): void {
    this.startTurn(turn, turn.startedAt)
    this.deps.sink.setActivity?.(null)
    this.deps.sink.setPromptSuggestion?.(null)
  }

  private startTurn(turn: ClaudeCurrentTurn, observedAt: number): void {
    this.opener.clearOrigin()
    this.steerHandoffEnd = null
    this.usageLimitEvidence = null
    this.deps.onOpen?.(turn)
    if (this.current) {
      this.deps.turnSuperseded()
      this.deps.endOpenWork(this.current.sessionId, observedAt)
      this.publish(this.current, {
        state: 'interrupted',
        completedAt: observedAt,
        outcome: 'superseded'
      })
    }
    this.current = turn
    this.cycleTurn = turn
  }

  commandInterruptRequested(turnId: string): void {
    if (this.current?.command && this.current.turnId === turnId) {
      this.current.command.interruptRequested = true
    }
  }

  /** The command was never sent; its turn is the host's to settle. */
  forgetCommand(turnId: string): void {
    if (this.current?.command && this.current.turnId === turnId) {
      this.usageLimitEvidence = null
      this.inputChoiceWorkObserved = false
      this.current = this.cycleTurn = null
    }
  }

  /** Open once for root output; child work stays inside its parent turn. */
  ensureOpen(
    frame: Record<string, unknown>,
    source: ClaudeTurnSource | null,
    observedAt: number,
    origin?: ClaudeTurnOrigin
  ): void {
    this.opener.noteOrigin(origin)
    this.opener.ensureOpen(frame, source, observedAt)
  }

  /** Other work reported while a notice's turn is open, so the reply may answer it too. */
  addOriginCalls(callIds: readonly string[]): void {
    const turn = this.current
    if (!turn?.originTurnItemId) {
      return
    }
    const merged = mergeClaudeOriginCalls(turn.originCallIds, callIds)
    if (merged.length !== turn.originCallIds?.length) {
      turn.originCallIds = merged
      this.publish(turn)
    }
  }

  /** Settle activity and context facts in the same turn revision. */
  settle(
    settled: ClaudeTurnEnd,
    contextUsage?: AgentSessionContextUsage,
    stopped?: ClaudeStoppedTurnEnd
  ): void {
    // Only a verdictless end (idle) takes the held verdict, at idle's time; a real result keeps its own.
    const held = this.steerHandoffEnd
    const end =
      held && settled.outcome === undefined && settled.state === 'completed'
        ? { state: held.state, outcome: held.outcome, completedAt: settled.completedAt }
        : settled
    this.opener.clearOrigin()
    this.steerHandoffEnd = null
    const quotaEnd = (ending: ClaudeTurnEnd) =>
      this.current !== null &&
      ending.outcome === undefined &&
      this.usageLimitEvidence?.cause === 'quota'
    const readings = {
      ran: quotaEnd(end),
      stopped: stopped !== undefined && quotaEnd(stopped.end)
    }
    this.suppressReopenOnFailure(readings.ran || readings.stopped)
    this.cycleWorkObserved = this.inputChoiceWorkObserved = this.cycleToolResultObserved = false
    this.cycleTurn = null
    this.usageLimitEvidence = null
    // End suppressed work even when no turn is open, at the real settle time.
    this.deps.endOpenWork(this.current?.sessionId ?? null, settled.completedAt, true)
    if (this.current) {
      this.publish(
        this.current,
        end,
        contextUsage,
        readings.ran,
        stopped && {
          ...stopped,
          quotaEnd: readings.stopped
        }
      )
      this.current = this.cycleTurn = null
    }
    this.deps.sink.setActivity?.(null)
  }

  allowReopen(): void {
    this.reopenSuppressed = false
  }

  suppressReopen(): void {
    this.reopenSuppressed = true
  }

  /** Keep failure suppression latched until a send or a new provider cycle. */
  suppressReopenOnFailure(failed: boolean): void {
    this.reopenSuppressed ||= failed
  }

  private publish(
    turn: ClaudeCurrentTurn,
    end?: ClaudeTurnEnd,
    contextUsage?: AgentSessionContextUsage,
    quotaEnd = false,
    stopped?: ClaudeStoppedTurnEnd & { quotaEnd: boolean }
  ): void {
    const item = claudeTurnLifecycleItem(turn, end)
    const pending = end ? this.deps.takePendingContextUsage?.(item.identity) : undefined
    const usage = pending || contextUsage ? { ...pending, ...contextUsage } : undefined
    const write = { lifecycle: item.body, ...(usage ? { contextUsage: usage } : {}) }
    const finishWrite = () => {
      if (end) {
        this.deps.onContextUsagePersisted?.()
      }
    }
    if (end && stopped) {
      const ran = claudeTurnEndResolution(turn, end, usage, quotaEnd)
      const other = claudeTurnEndResolution(turn, stopped.end, usage, stopped.quotaEnd)
      const readings = {
        ran: ran.resolution,
        stopped: other.resolution,
        reservedBytes: Math.max(ran.reservedBytes, other.reservedBytes)
      }
      const options = { ...item.options, lifecycle: true, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
      if (
        writeClaudeStopReadings(this.deps.sink, stopped.check, readings, options, {
          publish: false
        })
      ) {
        this.deps.sink.publish({ coalescingKey: item.publishCoalescingKey })
        finishWrite()
        return
      }
    }
    if (quotaEnd && refineClaudeQuotaTurnEnd(this.deps.sink, item.identity, write)) {
      finishWrite()
      return
    }
    writeAgentJournalTurnRow(this.deps.sink, { identity: item.identity }, write, {
      publish: false,
      options: { ...item.options, lifecycle: true }
    })
    // Separate keys preserve a queued start publication when the end arrives.
    this.deps.sink.publish({ coalescingKey: item.publishCoalescingKey })
    finishWrite()
  }
}

/** Takes the CLI's guess at the next prompt off the journal path, so no turn, context or activity
 *  logic sees it. It arrives after `result`; a turn or a send started since then makes it stale. */
export function withClaudePromptSuggestions(
  turn: Pick<ClaudeOpenTurn, 'isOpen'>,
  sink: Pick<StructuredAgentSessionEventSink, 'setPromptSuggestion'>,
  handle: (event: ClaudeStructuredSessionEvent) => void
): (event: ClaudeStructuredSessionEvent) => void {
  return (event) => {
    if (event.type !== 'message' || event.message.type !== 'prompt_suggestion') {
      handle(event)
      return
    }
    const { suggestion, uuid } = event.message
    const text = readPromptSuggestionText(suggestion)
    if (!turn.isOpen && !event.startedSend && typeof uuid === 'string' && text) {
      startPredictionAttempt()
      reportPrediction({ agent: 'claude', source: 'native', status: 'suggestion' })
      sink.setPromptSuggestion?.({ id: uuid, text })
    }
  }
}
