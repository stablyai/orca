import type { AgentChildWorkEvidence } from '../../../shared/agent-status/child-work/agent-status-child-work-evidence'
import { readAgentSessionFailureFact } from '../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../shared/agent-session/failures/agent-session-failure-words'
import type { ProviderTimelineEvent } from '../../native-chat/agent-session-timeline/provider-timeline-event'
import type { AcpTimelineTranslator } from '../timeline/acp-timeline-translator'
import type { AcpFailedPromptHold } from '../timeline/acp-turn-failures'
import { acpPromptTurnId } from '../timeline/acp-prompt-turns'
import { AcpRequestTimeoutError, AcpRpcError } from '../transport/acp-errors'
import type { AcpStructuredLane, AcpStructuredLaneDeps } from './acp-structured-lane'
import { acpChildWorkEntries } from './acp-live-child-work'

// Publish child-work evidence only after preceding journal events commit.
export type AcpLaneEntry =
  | ProviderTimelineEvent
  | { type: 'subagent.work'; evidence: AgentChildWorkEvidence[] }
  | { type: 'ownership.publish'; publish: () => void }
  | { type: 'turn.adopt'; turn: string; userItemId: string; at: number }

export class AcpLaneEntries {
  readonly backlog: AcpLaneEntry[] = []
  private readonly pending = new Set<AcpLaneEntry>()
  private held?: {
    turn: string
    timer: ReturnType<typeof setTimeout>
    expire: (at: number) => ProviderTimelineEvent[]
  }

  constructor(
    private readonly deps: AcpStructuredLaneDeps,
    private readonly logger: AcpStructuredLaneDeps['logger'],
    private readonly lane: Pick<AcpStructuredLane, 'apply' | 'retry'>
  ) {}

  /** Wait only for the current managed prompt, and never extend the deadline on duplicate notices. */
  holdFailure: AcpFailedPromptHold = (turn, expire) => {
    if (this.held) {
      return this.held.turn === turn
    }
    if (!this.deps.awaitFailedPrompt?.()) {
      return false
    }
    const timer = setTimeout(() => this.clearHold(true), 2_000)
    timer.unref?.()
    this.held = { turn, expire, timer }
    return true
  }

  clearHold(expired = false): void {
    const held = this.held
    if (!held) {
      return
    }
    this.held = undefined
    clearTimeout(held.timer)
    if (expired) {
      // Once sealed, a late billing reply cannot refine this turn or delay its publication.
      for (const entry of this.pending) {
        if (entry.type === 'item.update' && entry.join?.turn === held.turn) {
          this.pending.delete(entry)
        }
      }
      // The turn ends now. Backdating it to the notice would hide an intervening Stop from the journal.
      this.lane.apply(held.expire(this.deps.now?.() ?? Date.now()))
    }
  }

  append(translator: AcpTimelineTranslator, events: readonly ProviderTimelineEvent[]): void {
    if (this.held) {
      for (const event of events) {
        if (event.type === 'turn.end' && event.turn === this.held.turn) {
          this.clearHold()
          break
        }
        if (event.type === 'session.ended') {
          this.clearHold(true)
          break
        }
      }
    }
    // Before the batch: a turn end published first would read as a wait on a task still in the dock.
    this.backlog.push(
      ...acpChildWorkEntries(translator.backgroundTasks.drainRemovals()),
      ...(this.deps.dialect.usageLimitReset
        ? events.map((event) => this.prepare(event, translator))
        : events),
      ...acpChildWorkEntries(translator.subagents.drainEvidence())
    )
    const publish = translator.publication()
    if (publish) {
      this.backlog.push({ type: 'ownership.publish', publish })
    }
  }

  ready(): boolean {
    return this.backlog.length > 0 && (!this.pending.size || !this.pending.has(this.backlog[0]))
  }

  private prepare(
    event: ProviderTimelineEvent,
    translator: AcpTimelineTranslator
  ): ProviderTimelineEvent {
    if (event.type === 'session.ended') {
      // Closing drains synchronously, even when the provider never answered the lookup.
      this.pending.clear()
      return event
    }
    const { connection, dialect, providerSessionId } = this.deps
    if (
      event.type !== 'item.update' ||
      event.body.kind !== 'status' ||
      event.producer ||
      event.join?.thread !== providerSessionId ||
      !event.join.turn ||
      !connection ||
      connection.kept?.agentExited
    ) {
      return event
    }
    const body = event.body
    const failure = readAgentSessionFailureFact(body.failure)
    if (
      failure?.kind !== 'usageLimitReached' ||
      !failure.usageLimit ||
      failure.usageLimit.resetsAt !== undefined ||
      translator.failures.quotaFinal(event.join.turn)
    ) {
      return event
    }
    const turn = event.join.turn
    const reading = dialect.usageLimitReset?.(connection, this.deps.now?.() ?? Date.now())
    if (!reading) {
      return event
    }
    // Resolve before publishing the turn end: a later reset could revive a cancelled turn.
    const entry = { ...event }
    this.pending.add(entry)
    void reading
      .catch((error: unknown) => {
        this.logger.warn('ACP usage limit reset unavailable', {
          scope: 'acp-usage-limit',
          sessionId: this.deps.sessionId,
          reason:
            error instanceof AcpRpcError
              ? error.code
              : error instanceof AcpRequestTimeoutError
                ? 'timeout'
                : 'lookup failed'
        })
        return undefined
      })
      .then((result) => {
        if (!this.pending.has(entry)) {
          return
        }
        const limit = translator.failures.confirmReset(turn, result)
        if (limit) {
          entry.body = {
            ...body,
            ...agentSessionFailureWords(
              { ...failure, usageLimit: limit },
              { agentName: this.deps.agentName, surface: 'row' }
            )
          }
        }
      })
      .finally(() => {
        if (this.pending.delete(entry)) {
          this.lane.retry()
        }
      })
    return entry
  }
}

export function dropPendingAcpRequests(entries: readonly AcpLaneEntry[]): void {
  for (const entry of entries) {
    if (entry.type === 'request.open') {
      entry.onDropped?.()
    }
  }
}

export function hasPendingAcpDiagnostic(
  entries: readonly AcpLaneEntry[],
  providerSessionId: string,
  clientMessageId: string
): boolean {
  const turn = acpPromptTurnId(clientMessageId)
  return entries.some(
    (event) =>
      event.type === 'item.update' &&
      event.body.kind === 'status' &&
      !event.producer &&
      event.join?.thread === providerSessionId &&
      event.join.turn === turn
  )
}
