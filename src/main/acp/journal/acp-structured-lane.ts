// Preserve event order across journal backpressure; hold later events until the sink accepts.

import {
  agentJournalItemKey,
  parseAgentJournalItemKey
} from '#shared/agent-session/journal/agent-session-journal-item-key'
import {
  createProviderTimelineAssembler,
  type ProviderTimelineAssembler
} from '../../native-chat/agent-session-timeline/provider-timeline-assembler'
import type { ProviderTimelineEvent } from '../../native-chat/agent-session-timeline/provider-timeline-event'
import { acpPromptTurnId } from '../timeline/acp-prompt-turns'
import {
  createLegacyProviderTimelineIdentityScheme,
  spellProviderTimelineKey
} from '../../native-chat/agent-session-timeline/provider-timeline-identity'
import type { ProviderTimelineSink } from '../../native-chat/agent-session-timeline/provider-timeline-plan'
import type { StructuredAgentSessionCommandRun } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import type { AcpChildStops, AcpDialect } from '../acp-dialects/acp-dialect'
import type { AcpLocalPidProbe } from '../timeline/acp-background-task-timeline'
import { AcpTimelineTranslator } from '../timeline/acp-timeline-translator'
import { isAcpBackgroundTaskChildWorkEvent } from '../timeline/acp-background-task-child-work'
import { AcpLiveChildWork, acpChildWorkEntries } from './acp-live-child-work'
import type { AgentChildWorkEvidence } from '#shared/agent-status/child-work/agent-status-child-work-evidence'
import {
  neverThrowingStructuredAgentSessionLogger,
  type StructuredAgentSessionLogger
} from '../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import type { AcpTextDrop } from '../timeline/acp-turn-messages'
import { AGENT_JOURNAL_THREAD_SCOPE } from '#shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalGoalStopRecovery } from '#shared/agent-session/journal/agent-journal-status-item-fields'
import { AcpAgentTurnQuiet } from './acp-agent-turn-quiet'
import { AcpLaneBackpressure } from './acp-lane-backpressure'
import {
  dropPendingAcpRequests,
  hasPendingAcpDiagnostic,
  type AcpLaneEntry
} from './acp-lane-entries'
import { AcpLaneTurnWatchers } from './acp-lane-turn-watchers'

const GOAL_STOP_RECOVERY = 'goal-stop-recovery'

export type AcpStructuredLaneDeps = {
  sink: ProviderTimelineSink
  sessionId: string
  agent: string
  agentName: string
  generation: string
  /** A relayed agent's requests are its process's: a reattach keeps their cards. */
  requestGeneration?: string
  providerSessionId: string
  dialect: AcpDialect
  logger: StructuredAgentSessionLogger
  /** First provider event confirms receipt of an Orca send. */
  onInputAccepted: (clientMessageId: string) => void
  /** Permanent sink refusal prevents further journaling. */
  onFailed: (reason: string) => void
  onChildWorkEvidence?: (evidence: AgentChildWorkEvidence[]) => void
  onChildWorkFailure?: (error: unknown) => void
  now?: () => number
  childStops?: () => AcpChildStops
  /** An agent-started turn ended (quiet, Stop or a send): its messages stream no more. */
  onAgentTurnEnded?: () => void
  /** An unprompted agent turn settled a session-loss notice. */
  onSessionLost?: (error: Error) => void
  /** Present only when the provider child shares this OS PID namespace. */
  probeLocalPid?: AcpLocalPidProbe
  workingContextWindow?: (reported: number) => number
}

export class AcpStructuredLane {
  readonly translator: AcpTimelineTranslator
  onBackgroundCommandsChanged?: (live: boolean) => void
  private readonly assembler: ProviderTimelineAssembler
  private readonly backlog: AcpLaneEntry[] = []
  private readonly turnWatchers = new AcpLaneTurnWatchers(
    () => this.openTurnId,
    () => this.pendingOpenTurnId
  )
  private readonly requestIdentity: ReturnType<typeof createLegacyProviderTimelineIdentityScheme>
  readonly backpressure = new AcpLaneBackpressure()
  readonly agentTurn = new AcpAgentTurnQuiet(this, () => this.deps.now?.() ?? Date.now())
  readonly agentTurnEnded = (): void => this.deps.onAgentTurnEnded?.()
  readonly sessionLost = (error: Error): void => this.deps.onSessionLost?.(error)
  private readonly children = new AcpLiveChildWork(
    () => this.deps.childStops?.(),
    (taskId) => this.translator.backgroundTasks.hidesFromChildWork(taskId)
  )
  private failed = false
  private ended = false
  private disposed = false
  private readonly logger: StructuredAgentSessionLogger

  constructor(private readonly deps: AcpStructuredLaneDeps) {
    this.logger = neverThrowingStructuredAgentSessionLogger(deps.logger)
    this.requestIdentity = createLegacyProviderTimelineIdentityScheme({
      agent: deps.agent,
      sessionId: deps.sessionId
    })
    this.translator = new AcpTimelineTranslator({
      sessionId: deps.providerSessionId,
      dialect: deps.dialect,
      agentName: deps.agentName,
      onTextDropped: (drop) => this.reportTextDrop(drop),
      numbersMessages: deps.requestGeneration !== undefined,
      ...(deps.probeLocalPid ? { probeLocalPid: deps.probeLocalPid } : {}),
      workingContextWindow: deps.workingContextWindow
    })
    this.assembler = createProviderTimelineAssembler({
      sink: deps.sink,
      sessionId: deps.sessionId,
      agent: deps.agent,
      generation: deps.generation,
      ...(deps.requestGeneration ? { requestGeneration: deps.requestGeneration } : {}),
      namespace: deps.providerSessionId
    })
  }

  hasPendingDiagnostic(clientMessageId: string): boolean {
    return (
      !this.failed &&
      !this.disposed &&
      !this.ended &&
      hasPendingAcpDiagnostic(this.backlog, this.deps.providerSessionId, clientMessageId)
    )
  }

  get openTurnId(): string | null {
    return this.assembler.openTurnId
  }

  /** The turn queued to open while journal backpressure holds `turn.open` in the backlog. */
  get pendingOpenTurnId(): string | null {
    if (
      this.failed ||
      this.disposed ||
      this.openTurnId !== null ||
      !this.backpressure.isBackpressured
    ) {
      return null
    }
    let open: string | null = null
    for (const entry of this.backlog) {
      if ((entry.type === 'turn.open' || entry.type === 'turn.adopt') && entry.turn !== undefined) {
        open = spellProviderTimelineKey(this.deps.providerSessionId, {
          source: 'provider',
          value: entry.turn
        })
      } else if (entry.type === 'turn.end') {
        if (entry.turn === undefined) {
          open = null
        } else {
          const ended = spellProviderTimelineKey(this.deps.providerSessionId, {
            source: 'provider',
            value: entry.turn
          })
          if (open === ended) {
            open = null
          }
        }
      }
    }
    return open
  }

  turnItemId = (turn: string): string => {
    const key = { source: 'provider' as const, value: turn }
    return agentJournalItemKey(
      this.requestIdentity.turn({ namespace: this.deps.providerSessionId, key })
    )
  }

  /** See `ProviderTimelineAssembler.adoptTurn`; queued so adoption runs once earlier events drain. */
  adoptTurn(turn: string, userItemId: string, at: number): void {
    if (!this.failed && !this.disposed) {
      this.backlog.push({ type: 'turn.adopt', turn, userItemId, at })
      this.drain()
    }
  }

  promptTurnIdentity(clientMessageId: string) {
    const turnId = spellProviderTimelineKey(this.deps.providerSessionId, {
      source: 'provider',
      value: acpPromptTurnId(clientMessageId)
    })
    return !this.failed && !this.disposed && this.openTurnId === turnId
      ? this.assembler.openTurnIdentity
      : null
  }

  beginCommand(command: StructuredAgentSessionCommandRun): void {
    if (this.failed || this.disposed || this.backlog.length > 0) {
      throw new Error('ACP timeline has not drained for this command')
    }
    this.assembler.beginCommand(command)
  }

  forgetCommand(turnId: string): void {
    this.assembler.forgetCommand(turnId)
  }

  apply(events: readonly ProviderTimelineEvent[]): void {
    if (this.failed || this.disposed) {
      dropPendingAcpRequests(events)
      return
    }
    // Before the batch: a turn end published first would read as a wait on a task still in the dock.
    this.backlog.push(
      ...acpChildWorkEntries(this.translator.backgroundTasks.drainRemovals()),
      ...events,
      ...acpChildWorkEntries(this.translator.subagents.drainEvidence())
    )
    const publish = this.translator.publication()
    if (publish) {
      this.backlog.push({ type: 'ownership.publish', publish })
    }
    this.drain()
    this.agentTurn.observe(events)
  }

  goalStopRecoveryItemId(): string {
    return agentJournalItemKey(
      this.requestIdentity.item({
        family: 'item',
        thread: null,
        namespace: this.deps.providerSessionId,
        key: { source: 'provider', value: GOAL_STOP_RECOVERY }
      })
    )
  }

  reportGoalStopRecovery(goalStopRecovery?: AgentJournalGoalStopRecovery): void {
    this.apply([
      {
        type: 'item.update',
        item: GOAL_STOP_RECOVERY,
        join: { scope: AGENT_JOURNAL_THREAD_SCOPE },
        body: goalStopRecovery
          ? { kind: 'status', text: 'Goal Stop needs confirmation', goalStopRecovery }
          : { kind: 'status', text: 'Goal stopped' }
      }
    ])
  }

  onTurnOpened(notify: () => void): void {
    this.turnWatchers.onOpened(notify)
  }

  /** Resolves when the turn leaves or further writes become impossible. */
  whenTurnLeaves(turnId: string, signal?: AbortSignal): Promise<void> {
    return this.turnWatchers.whenLeaves(turnId, signal)
  }

  retry(): void {
    this.drain()
  }

  /** Matches this acquisition's request row, including reused-key incarnations. */
  isRequestRow(itemId: string, requestKey: string): boolean {
    const identity = parseAgentJournalItemKey(itemId)
    if (identity?.provider !== 'legacy' || identity.sessionId !== this.deps.sessionId) {
      return false
    }
    const generation = this.deps.requestGeneration ?? this.deps.generation
    const first = this.requestIdentity.request({ generation, key: requestKey, incarnation: 1 })
    const prefix = first.provider === 'legacy' ? first.recordId : null
    return identity.recordId === prefix || identity.recordId.startsWith(`${prefix}#`)
  }

  flush(): void {
    this.assembler.flush()
  }

  dispose(): void {
    if (this.disposed) {
      return
    }
    this.disposed = true
    this.backpressure.close()
    this.translator.dispose()
    this.agentTurn.dispose()
    this.assembler.dispose()
    this.turnWatchers.close()
    dropPendingAcpRequests(this.backlog.splice(0))
    // Observation has ended even if its journal edge was refused; drain admitted snapshots first.
    const end = (): void => this.publishSessionEnd()
    void Promise.resolve(this.deps.sink.written?.()).then(end, end)
  }

  private drain(): void {
    this.backpressure.clearRetry()
    while (this.backlog.length > 0 && !this.failed && !this.disposed) {
      const event = this.backlog[0]
      if (event.type === 'turn.adopt') {
        this.assembler.adoptTurn(event.turn, event.userItemId, event.at)
        this.backlog.shift()
        continue
      }
      if (event.type === 'ownership.publish' || event.type === 'subagent.work') {
        const publish =
          event.type === 'ownership.publish'
            ? event.publish
            : () => this.publishEvidence(this.children.subagents(event.evidence))
        if (
          (event.type === 'ownership.publish' || !this.ended) &&
          !this.queuePublication(publish)
        ) {
          break
        }
        this.backlog.shift()
        continue
      }
      const { admission, dropped } = this.assembler.apply(
        event,
        event.type === 'session.ended'
          ? () => this.publishSessionEnd()
          : isAcpBackgroundTaskChildWorkEvent(event)
            ? () => this.publishChildWork(event)
            : undefined
      )
      if (dropped === 'stream-mismatch' && event.type === 'text.delta') {
        this.reportTextDrop({
          reason: dropped,
          itemId: 'id' in event.item ? event.item.id : undefined,
          channel: event.channel,
          threadId: event.join?.thread,
          turnId: event.join?.turn,
          producerAgentId: event.producer?.agentId
        })
      }
      if (!admission.accepted) {
        this.refused(admission.reason)
        break
      }
      this.backlog.shift()
      if (dropped !== undefined && event.type === 'request.open') {
        event.onDropped?.()
      }
      // Ignore live-child evidence after session end.
      this.ended ||= event.type === 'session.ended' && dropped === undefined
      if (event.type === 'input.accepted') {
        this.deps.onInputAccepted(event.clientMessageId)
      }
    }
    if (this.backlog.length === 0 && !this.failed && !this.disposed) {
      this.backpressure.clearBackpressure()
    }
    this.turnWatchers.notify()
  }

  /** A background task's live state for the host's work view (also a restated one's, rowless). */
  publishChildWork(event: ProviderTimelineEvent): void {
    const evidence = this.children.tasks(event, this.deps.now?.() ?? Date.now())
    if (evidence.length > 0) {
      this.publishEvidence(evidence)
    }
  }

  /** Stop support learned after children were published (a kept agent's late probe). */
  restateChildStops(): void {
    const restated = this.children.restated(this.deps.now?.() ?? Date.now())
    if (restated.length > 0 && !this.ended && !this.disposed) {
      this.publishEvidence(restated)
    }
  }

  private refused(reason: string): void {
    if (reason === 'backpressure') {
      this.backpressure.scheduleRetry(() => this.drain())
      return
    }
    this.failed = true
    this.backpressure.close()
    this.translator.dispose()
    this.turnWatchers.close()
    dropPendingAcpRequests(this.backlog.splice(0))
    this.deps.onFailed(reason)
  }

  private queuePublication(onPublished: () => void): boolean {
    const admission = this.deps.sink.tryAppendTransition({
      steps: [],
      lifecycle: false,
      publish: false,
      onPublished
    })
    if (!admission.accepted) {
      this.refused(admission.reason)
    }
    return admission.accepted
  }

  private publishEvidence(evidence: AgentChildWorkEvidence[]): void {
    try {
      this.deps.onChildWorkEvidence?.(evidence)
      if (
        this.onBackgroundCommandsChanged &&
        evidence.some(
          (e) =>
            (e.type === 'removed' && e.handle.idKind === 'task_id') ||
            (e.type === 'live' && e.child.kind === 'command')
        )
      ) {
        this.onBackgroundCommandsChanged(this.translator.backgroundTasks.hasLiveCommand)
      }
    } catch (error) {
      try {
        this.deps.onChildWorkFailure?.(error)
      } catch {
        // Diagnostics cannot fail an admitted journal transition.
      }
    }
  }

  private publishSessionEnd(): void {
    this.onBackgroundCommandsChanged?.(false)
    this.publishEvidence([{ type: 'session-ended', observedAt: this.deps.now?.() ?? Date.now() }])
  }

  private reportTextDrop(drop: AcpTextDrop): void {
    this.logger.warn('ACP text chunk rejected by its message stream', {
      scope: `acp-text-${drop.reason}`,
      sessionId: this.deps.sessionId,
      providerSessionId: this.deps.providerSessionId,
      agent: this.deps.agent,
      generation: this.deps.generation,
      ...drop
    })
  }
}
