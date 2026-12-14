// Asynchronous NON_BLOCKING delegation from Gemini Live to the current chat's own agent.
// Reuses Orca's structured send, turn correlation, approval UI, and cancellation APIs.

import { randomUUID } from 'node:crypto'
import type { AgentJournalMessageItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { createStructuredAgentSessionOperationId } from '../../../../shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import { agentSessionSendBodyFingerprint } from '../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import type { AgentSessionGeminiLiveDelegationStatus } from '../../../../shared/agent-session/gemini-live-voice'
import { sendAgentTurn } from '../../../runtime/orchestration/turn-delivery/send-agent-turn'
import {
  observeStructuredSend,
  structuredSendEvidenceChanged,
  type StructuredSendObservationHost
} from '../../agent-session-wire/delivery/structured-agent-session-send-observation'
import type { StructuredAgentSessionHost } from '../../agent-session-wire/host/structured-agent-session-host'
import {
  inspectDelegatedTurn,
  type GeminiLiveDelegationOutcome
} from './gemini-live-delegation-verdict'

export type { GeminiLiveDelegationOutcome }

const DELEGATION_TIMEOUT_MS = 10 * 60_000
const POLL_DEBOUNCE_MS = 120

export type GeminiLiveDelegationHost = StructuredSendObservationHost &
  Pick<
    StructuredAgentSessionHost,
    | 'send'
    | 'waitForSendSettlement'
    | 'cancel'
    | 'subscribeTurnCompletions'
    | 'observeConversationPublications'
  > & {
    deps: {
      store: Pick<StructuredAgentSessionHost['deps']['store'], 'getConversation'>
    }
  }

type ActiveDelegation = {
  toolCallId: string
  controller: AbortController
  cancelled: boolean
  runningTurnId: string | null
  lastBlocked: 'permission' | 'question' | null
}

export class GeminiLiveDelegationManager {
  private readonly seenToolCallIds = new Set<string>()
  private readonly active = new Map<string, ActiveDelegation>()
  private disposed = false

  constructor(
    private readonly host: GeminiLiveDelegationHost,
    private readonly sessionId: string,
    private readonly onStatus: (
      toolCallId: string,
      status: AgentSessionGeminiLiveDelegationStatus,
      summary?: string
    ) => void
  ) {}

  private callerKey(): string {
    return `voice:gemini-live:${this.sessionId}`
  }

  /** Submits one NON_BLOCKING delegation and resolves only when that exact turn settles. */
  async run(toolCallId: string, instruction: string): Promise<GeminiLiveDelegationOutcome | null> {
    if (this.disposed) {
      return null
    }
    const cleanInstruction = instruction.trim()
    if (!cleanInstruction) {
      return { status: 'refused', summary: 'Delegation instruction was empty.' }
    }
    // Idempotency guard: never dispatch the same toolCallId twice across retries or reconnects.
    if (this.seenToolCallIds.has(toolCallId)) {
      return {
        status: 'refused',
        summary: 'This delegation request was already submitted and will not be duplicated.'
      }
    }
    this.seenToolCallIds.add(toolCallId)
    const record = this.host.deps.store.getConversation(this.sessionId)
    if (!record) {
      return { status: 'refused', summary: 'This chat session is no longer available.' }
    }
    const entry: ActiveDelegation = {
      toolCallId,
      controller: new AbortController(),
      cancelled: false,
      runningTurnId: null,
      lastBlocked: null
    }
    this.active.set(toolCallId, entry)
    this.onStatus(toolCallId, 'started')

    try {
      const operationId = createStructuredAgentSessionOperationId(randomUUID)
      const body: AgentJournalMessageItem = {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: cleanInstruction }]
      }
      const fingerprint = agentSessionSendBodyFingerprint(this.sessionId, body)
      const outcome = await sendAgentTurn({
        kind: 'structured-session',
        host: this.host,
        sessionId: this.sessionId,
        callerKey: this.callerKey(),
        admissionOnly: true,
        turn: {
          body,
          operationId,
          expectedRuntimeFence: record.currentFence,
          delivery: 'queue',
          personsMessage: true
        }
      })
      if (this.disposed || entry.cancelled) {
        return null
      }
      if (outcome.kind === 'refused') {
        const summary = outcome.refusal.message || 'The chat agent refused the delegated request.'
        this.onStatus(toolCallId, 'failed', summary)
        return { status: 'refused', summary }
      }
      const result = await this.waitForExactTurn(entry, operationId, fingerprint)
      if (this.disposed || entry.cancelled || !result) {
        return null
      }
      const nextStatus =
        result.status === 'completed'
          ? 'completed'
          : result.status === 'cancelled'
            ? 'cancelled'
            : 'failed'
      this.onStatus(toolCallId, nextStatus, result.summary)
      return result
    } catch (error) {
      if (this.disposed || entry.cancelled) {
        return null
      }
      const summary = error instanceof Error ? error.message : 'Delegation failed unexpectedly.'
      this.onStatus(toolCallId, 'failed', summary)
      return { status: 'failed', summary }
    } finally {
      this.active.delete(toolCallId)
    }
  }

  cancel(toolCallId: string): void {
    const entry = this.active.get(toolCallId)
    if (!entry || entry.cancelled) {
      return
    }
    entry.cancelled = true
    entry.controller.abort()
    this.onStatus(toolCallId, 'cancelled')
    this.cancelRunningTurn(entry.runningTurnId)
  }

  cancelAllActive(): void {
    for (const toolCallId of [...this.active.keys()]) {
      this.cancel(toolCallId)
    }
  }

  /** Disconnect/hang-up stops watching immediately without cancelling work already running. */
  dispose(): void {
    if (this.disposed) {
      return
    }
    this.disposed = true
    for (const entry of this.active.values()) {
      entry.controller.abort()
    }
    this.active.clear()
  }

  private cancelRunningTurn(turnId: string | null): void {
    if (!turnId) {
      return
    }
    const record = this.host.deps.store.getConversation(this.sessionId)
    if (!record) {
      return
    }
    void this.host
      .cancel(
        { callerKey: this.callerKey() },
        {
          envelope: {
            sessionId: this.sessionId,
            clientOperationId: createStructuredAgentSessionOperationId(randomUUID),
            expectedRuntimeFence: record.currentFence
          },
          turnId
        }
      )
      .catch(() => undefined)
  }

  private async waitForExactTurn(
    entry: ActiveDelegation,
    clientMessageId: string,
    fingerprint: string
  ): Promise<GeminiLiveDelegationOutcome | null> {
    const { signal } = entry.controller
    let epoch: string | null = null
    let wake = (): void => {}
    let changes = 0
    let ended = false
    let debounceTimer: ReturnType<typeof setTimeout> | null = null
    const bumpNow = (): void => {
      changes += 1
      wake()
    }
    const bumpDebounced = (): void => {
      if (debounceTimer === null) {
        debounceTimer = setTimeout(() => {
          debounceTimer = null
          bumpNow()
        }, POLL_DEBOUNCE_MS)
      }
    }
    const deadlineTimer = setTimeout(() => entry.controller.abort(), DELEGATION_TIMEOUT_MS)
    const stopCompletions = this.host.subscribeTurnCompletions({
      id: `gemini-live-delegation:${randomUUID()}`,
      sessionId: this.sessionId,
      includePrompts: true,
      emit: (event) => {
        if (event.type === 'end') {
          ended = true
          bumpNow()
        } else if (
          (event.type === 'completion' && event.completion.sessionId === this.sessionId) ||
          (event.type === 'prompt' && event.prompt.sessionId === this.sessionId)
        ) {
          bumpNow()
        }
      }
    })
    let seeded = false
    const stopJournal = this.host.observeConversationPublications(this.sessionId, {
      next: (hint) => {
        if (hint.kind === 'end') {
          ended = true
          bumpNow()
        } else if (seeded && (epoch === null || structuredSendEvidenceChanged(hint, epoch))) {
          bumpDebounced()
        }
        seeded = true
      },
      error: bumpNow
    })
    const onAbort = (): void => bumpNow()
    signal.addEventListener('abort', onAbort, { once: true })

    try {
      for (;;) {
        if (signal.aborted) {
          return entry.cancelled || this.disposed
            ? null
            : { status: 'unavailable', summary: 'The delegated task timed out before finishing.' }
        }
        const before = changes
        const observed = await observeStructuredSend(
          this.host,
          { sessionId: this.sessionId, clientMessageId },
          { throughAnchoredTurns: true, withoutToolOutput: true, sendTurnEvidence: true },
          { signal }
        )
        if (signal.aborted) {
          return null
        }
        epoch ??= observed.journal.cursor.epoch
        if (observed.journal.cursor.epoch !== epoch) {
          return { status: 'unavailable', summary: 'The chat context changed before the task finished.' }
        }
        const inspected = await inspectDelegatedTurn(observed, clientMessageId, fingerprint)
        if (inspected.kind === 'done') {
          return inspected.outcome
        }
        entry.runningTurnId = inspected.runningTurnId
        if (inspected.blockedOn && entry.lastBlocked !== inspected.blockedOn) {
          entry.lastBlocked = inspected.blockedOn
          this.onStatus(
            entry.toolCallId,
            inspected.blockedOn === 'permission' ? 'awaiting-approval' : 'awaiting-answer'
          )
        }
        if (ended) {
          return { status: 'unavailable', summary: 'The chat host stopped before the task finished.' }
        }
        if (changes === before) {
          await new Promise<void>((resolve) => {
            wake = resolve
          })
          wake = () => {}
        }
      }
    } finally {
      clearTimeout(deadlineTimer)
      if (debounceTimer !== null) {
        clearTimeout(debounceTimer)
      }
      signal.removeEventListener('abort', onAbort)
      stopJournal()
      stopCompletions()
    }
  }
}
