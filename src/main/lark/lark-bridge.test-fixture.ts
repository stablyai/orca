import type { JournalConnectorReplyRow } from '../../shared/agent-session/journal/journal-connector-reply'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import type {
  ConversationEvent,
  ConversationWatchListener
} from '../external-conversations/external-conversation-events'
import type { Delivery } from '../external-conversations/external-conversation-types'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'

type RecordedStart = {
  externalId: string
  botId: string
  prompt: string
  role?: string
  replyAccount?: string
  noAccessCount: number
}

export function makeFakeSeam() {
  const listeners = new Set<ConversationWatchListener>()
  const linked = new Set<string>()
  const starts: RecordedStart[] = []
  const sends: {
    externalId: string
    text: string
    noAccessCount: number
    replyAccount?: string
  }[] = []
  const answers: { externalId: string; promptId: string; answer: unknown }[] = []
  const cancels: { externalId: string; turnId?: number }[] = []
  let nextStartOutcome: Delivery | null = null
  let nextSendOutcome: Delivery | null = null

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double implements only the seam methods LarkBridge calls.
  const seam = {
    watch: (_host: unknown, listener: ConversationWatchListener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    linkedChat: (key: { externalId: string }) =>
      linked.has(key.externalId) ? { sessionId: `sess_${key.externalId}` } : null,
    start: async (
      _host: unknown,
      key: { externalId: string },
      _deliveryId: string,
      input: {
        target: { botId: string }
        prompt: string
        reply?: { account: string }
        asker?: { role: string; context: { kind: string }[] }
      }
    ) => {
      const initial = nextStartOutcome ?? ({ outcome: 'accepted' } as const)
      nextStartOutcome = null
      if (initial.outcome === 'accepted') {
        linked.add(key.externalId)
      }
      starts.push({
        externalId: key.externalId,
        botId: input.target.botId,
        prompt: input.prompt,
        role: input.asker?.role,
        replyAccount: input.reply?.account,
        noAccessCount: input.asker?.context.filter((c) => c.kind === 'no_access').length ?? 0
      })
      return { conversation: key, initial }
    },
    send: async (
      _host: unknown,
      key: { externalId: string },
      _deliveryId: string,
      msg: { text: string; reply?: { account: string }; asker?: { context: { kind: string }[] } }
    ) => {
      const outcome = nextSendOutcome ?? ({ outcome: 'accepted' } as const)
      nextSendOutcome = null
      sends.push({
        externalId: key.externalId,
        text: msg.text,
        replyAccount: msg.reply?.account,
        noAccessCount: msg.asker?.context.filter((c) => c.kind === 'no_access').length ?? 0
      })
      return outcome
    },
    answer: async (
      _host: unknown,
      key: { externalId: string },
      promptId: string,
      answer: unknown
    ) => {
      answers.push({ externalId: key.externalId, promptId, answer })
      return { outcome: 'accepted' as const }
    },
    cancel: async (_host: unknown, key: { externalId: string }, _id?: string, turnId?: number) => {
      cancels.push({ externalId: key.externalId, ...(turnId !== undefined ? { turnId } : {}) })
      return { outcome: 'accepted' as const }
    }
  } as unknown as ExternalConversationSeam

  const emit = (event: ConversationEvent) => {
    for (const listener of listeners) {
      listener(event)
    }
  }

  return {
    seam,
    starts,
    sends,
    answers,
    cancels,
    emit,
    setNextStartOutcome: (d: Delivery | null) => {
      nextStartOutcome = d
    },
    setNextSendOutcome: (d: Delivery | null) => {
      nextSendOutcome = d
    }
  }
}

export function makeFakeReplyJournal() {
  const rows: JournalConnectorReplyRow[] = []
  const sentKeys: { account: string; deliveryId: string }[] = []
  const journal: ConnectorReplyJournal = {
    read: async () => [...rows],
    readOwed: async (account) => rows.filter((r) => r.account === account && r.fill !== undefined),
    fillOutcomes: async () => true,
    sent: async (keys) => {
      for (const k of keys) {
        sentKeys.push(k)
        const idx = rows.findIndex((r) => r.account === k.account && r.deliveryId === k.deliveryId)
        if (idx !== -1) {
          rows.splice(idx, 1)
        }
      }
    }
  }
  return { journal, rows, sentKeys }
}
