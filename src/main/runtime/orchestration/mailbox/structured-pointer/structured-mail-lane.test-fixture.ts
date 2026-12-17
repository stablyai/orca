import { vi } from 'vitest'
import type { OrchestrationDb } from '../../db/orchestration-db'
import type { StructuredSendAnswer } from '../../../../native-chat/agent-session-journal/journal-mail-observation'
import type { AgentJournalMessageItem } from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  orchestrationMailNotice,
  type AgentMessageSource
} from '../../../../../shared/agent-session/journal/agent-session-message-source'
import type { ChatMailPlace } from '../../../../../shared/connectors/external-conversation-link'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import type {
  StructuredMailboxPointerHost,
  StructuredMailReportItem
} from './structured-mailbox-pointer-host-contract'
import { OrchestrationStructuredMailboxPointerDelivery } from './structured-mailbox-pointer-delivery'
export const SESSION = testOrcaSessionId('00000000-0000-4000-8000-000000000001')
export const MAILBOX = `orca_session_id:${SESSION}`

type Card = {
  operationId: string
  body: AgentJournalMessageItem
  /** 'handing-over': handed to the agent, with no answer yet. */
  state: 'accepted' | 'waiting' | 'handing-over' | 'withdrawn' | 'unknown' | 'rejected-recovered'
}

/** The chat's journal: cards it admitted, by operation id. Survives a restart of the lane. */
export class Chat {
  cards = new Map<string, Card>()
  idle = true
  /** A crash inside the send: 'before' admission; 'unjoined', once the journal has the card but
   *  before the lane hears it was admitted; or 'after' that, before the send returns. */
  crash: 'before' | 'unjoined' | 'after' | null = null
  /** The journal epoch its observations are read in. */
  epoch = 'epoch-1'
  /** The chat can't say whether the agent got what it was handed. */
  inDoubt = false
  /** Cards wait in the chat's queue instead of being handed over at once. */
  queues = false
  /** Waiting cards a failed send left held. */
  paused = new Set<string>()
  /** A card handed over starts a turn: the chat is working from then on. */
  startsTurns = false
  /** Called after each card is admitted. */
  afterSend: () => void = () => undefined
  /** The session each card went to, by operation id. */
  sessions = new Map<string, string>()

  host(): StructuredMailboxPointerHost {
    const observe = (operationId: string): StructuredSendAnswer => {
      const state = this.cards.get(operationId)?.state
      if (state === 'handing-over') {
        return { kind: 'waiting', handingOver: true }
      }
      if (state === 'rejected-recovered') {
        return { kind: 'rejected', recovered: true, cancelled: false }
      }
      return state ? { kind: state } : { kind: 'absent' }
    }
    return {
      send: async (input) => {
        if (this.crash === 'before') {
          return new Promise(() => undefined)
        }
        if (!input.stillOwed()) {
          return { kind: 'obsolete' }
        }
        if (!this.cards.has(input.operationId)) {
          this.cards.set(input.operationId, {
            operationId: input.operationId,
            body: input.body,
            state: this.inDoubt ? 'unknown' : this.queues ? 'waiting' : 'accepted'
          })
        }
        if (this.crash === 'unjoined') {
          return new Promise(() => undefined)
        }
        input.admitted?.()
        if (this.crash === 'after') {
          return new Promise(() => undefined)
        }
        if (this.startsTurns) {
          this.idle = false
        }
        this.sessions.set(input.operationId, input.sessionId)
        this.afterSend()
        if (this.inDoubt) {
          return { kind: 'sent', state: 'unknown' }
        }
        // As the journal stored it, whatever the chat does after.
        return this.cards.get(input.operationId)?.state === 'waiting'
          ? { kind: 'queued' }
          : { kind: 'sent', state: 'accepted' }
      },
      observe: async (_sessionId, operationId) => observe(operationId),
      observeMail: async (attempt) => ({
        epoch: this.epoch,
        state: observe(attempt.operation_id),
        body: this.cards.get(attempt.operation_id)?.body ?? null,
        withdrawal:
          this.cards.get(attempt.operation_id)?.state === 'withdrawn' ? 'system' : 'unknown'
      }),
      wakeQueue: () => undefined,
      withdraw: async (_sessionId, operationId) => {
        const card = this.cards.get(operationId)
        if (card?.state === 'waiting') {
          card.state = 'withdrawn'
        }
        return observe(operationId)
      },
      waitingCard: async (_sessionId, operationId) =>
        this.cards.get(operationId)?.state === 'waiting' && !this.paused.has(operationId),
      idle: async () => this.idle,
      currentFence: () => 1,
      watchJournal: () => () => undefined
    }
  }

  /** The chat takes every waiting card in. */
  takeWaiting(): void {
    for (const card of this.cards.values()) {
      card.state = card.state === 'waiting' ? 'accepted' : card.state
    }
  }

  /** Message ids in the order the agent was handed them, one entry per card it still has. */
  handed(): string[][] {
    return [...this.cards.values()]
      .filter((card) => card.state !== 'withdrawn')
      .map(
        (card) =>
          orchestrationMailNotice(card.body.from)?.messages.map(({ messageId }) => messageId) ?? []
      )
  }
}

export function lane(
  db: OrchestrationDb,
  chat: Chat,
  reportItem?: StructuredMailReportItem,
  owner: () => string = () => SESSION,
  options?: {
    mailbox?: string
    conversationPlace?: (sessionId: string, from: AgentMessageSource) => ChatMailPlace | null
  }
) {
  const mailbox = options?.mailbox ?? MAILBOX
  return new OrchestrationStructuredMailboxPointerDelivery({
    ...(reportItem ? { reportItem } : {}),
    ...(options?.conversationPlace ? { conversationPlace: options.conversationPlace } : {}),
    getDb: () => db,
    getMessageWaiters: () => undefined,
    resolveStructuredTarget: (handle) =>
      handle === mailbox ? { sessionId: owner(), dispatchId: null } : null,
    mailboxEnded: () => false,
    unresolvedCustody: () => 'elsewhere',
    getCliCommand: () => 'orca',
    senderSnapshot: () => ({ name: 'peer', agent: null }),
    host: chat.host()
  })
}

/** Let passes finish: fake timers, then a few real event-loop turns (each card yields one). */
export async function drain(ms = 0): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms)
  for (let turn = 0; turn < 10; turn++) {
    await new Promise<void>((resolve) => setImmediate(resolve))
    await vi.advanceTimersByTimeAsync(0)
  }
}
