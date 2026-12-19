import type { AgentChildWorkEvidence } from '../../../shared/agent-status/child-work/agent-status-child-work-evidence'
import { readAgentSessionFailureFact } from '../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../shared/agent-session/failures/agent-session-failure-words'
import type { ProviderTimelineEvent } from '../../native-chat/agent-session-timeline/provider-timeline-event'
import type { AcpTimelineTranslator } from '../timeline/acp-timeline-translator'
import { acpPromptTurnId } from '../timeline/acp-prompt-turns'
import { AcpRequestTimeoutError, AcpRpcError } from '../transport/acp-errors'
import type { AcpStructuredLaneDeps } from './acp-structured-lane'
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

  constructor(
    private readonly deps: AcpStructuredLaneDeps,
    private readonly logger: AcpStructuredLaneDeps['logger'],
    private readonly drain: () => void
  ) {}

  append(translator: AcpTimelineTranslator, events: readonly ProviderTimelineEvent[]): void {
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
    if (failure?.kind !== 'usageLimitReached' || failure.usageLimit?.resetsAt || !failure.detail) {
      return event
    }
    const reading = dialect.usageLimitReset?.(
      connection,
      translator.failures.usageLimitResetDetail(event) ?? failure.detail.text,
      this.deps.now?.() ?? Date.now()
    )
    if (!reading) {
      return event
    }
    // Resolve before publishing the turn end: a later reset could revive a cancelled turn.
    const entry = { ...event }
    this.pending.add(entry)
    void reading
      .then(
        (limit) => {
          if (limit && this.pending.has(entry)) {
            entry.body = {
              ...body,
              ...agentSessionFailureWords(
                { ...failure, usageLimit: limit },
                { agentName: this.deps.agentName, surface: 'row' }
              )
            }
          }
        },
        (error: unknown) => {
          this.logger.warn('ACP usage limit reset unavailable; continue manually', {
            scope: 'acp-usage-limit',
            sessionId: this.deps.sessionId,
            reason:
              error instanceof AcpRpcError
                ? error.code
                : error instanceof AcpRequestTimeoutError
                  ? 'timeout'
                  : 'lookup failed'
          })
        }
      )
      .finally(() => {
        if (this.pending.delete(entry)) {
          this.drain()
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
