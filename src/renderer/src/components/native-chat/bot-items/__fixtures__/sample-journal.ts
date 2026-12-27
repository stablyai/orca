// Writes a bot chat as the journal rows its host would save, with a fixed clock.
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '#shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalTypedBy } from '#shared/agent-session/journal/agent-journal-typed-by'
import type {
  AgentMessageSender,
  OrchestrationMailMessage
} from '#shared/agent-session/journal/agent-session-message-source'
import type { NativeChatBlock } from '#shared/native-chat/native-chat-types'
import type { BotItemNoteEntry } from '#shared/bots/items/bot-item-note'

export type SampleMail = {
  messageId: string
  from: string
  type: string
  subject: string
  body: string
}

export type SampleBotJournal = {
  items: readonly AgentJournalRenderItem[]
  submissions: readonly AgentJournalSubmission[]
  /** Host clock of the last row. */
  now: () => number
  wait: (minutes: number) => void
  /** Opens a turn; every row until the next one belongs to it. */
  person: (
    text: string,
    extra?: { blocks?: NativeChatBlock[]; typedBy?: AgentJournalTypedBy }
  ) => void
  /** One notice with mail from each sender. */
  mail: (...sent: readonly { sender: AgentMessageSender; mail: SampleMail }[]) => void
  say: (text: string) => void
  tool: (name: string, input: unknown, output: string) => void
  note: (noteId: string, entries: BotItemNoteEntry[]) => void
  end: () => void
}

const SEPARATOR = '─'.repeat(60)

/** One mail banner as Orca writes it, with the field ranges its reader slices. */
function mailBanner(mail: SampleMail, at: number) {
  const lines = [`──── From: ${mail.from.toUpperCase()} (${mail.from}) (${mail.type}) ────`]
  const field = (value: string, prefix = ''): readonly [number, number] => {
    const start = lines.reduce((length, line) => length + line.length + 1, at + prefix.length)
    lines.push(prefix + value)
    return [start, start + value.length]
  }
  const subject = field(mail.subject, 'Subject: ')
  const body = field(mail.body)
  lines.push(SEPARATOR)
  return { text: lines.join('\n'), content: { subject, body } }
}

export function createSampleBotJournal(sessionId: string, startAt: number): SampleBotJournal {
  const items: AgentJournalRenderItem[] = []
  const submissions: AgentJournalSubmission[] = []
  let clock = startAt
  let turn: { id: string; userItemId: string; startedAt: number; at: number } | null = null

  const append = (itemId: string, body: AgentJournalItemBody, inTurn = true): void => {
    items.push({
      itemId,
      revision: 1,
      body,
      sequence: items.length + 1,
      observedAt: clock,
      turnScope: inTurn && turn ? { kind: 'turn', turnItemId: turn.id } : { kind: 'thread' }
    })
  }
  const rowId = (): string => `claude:${sessionId}:row-${items.length + 1}`
  const agentRow = (body: AgentJournalItemBody): void => {
    clock += 9_000
    append(rowId(), body)
  }
  const end = (): void => {
    if (!turn) {
      return
    }
    const { id, userItemId, startedAt, at } = turn
    clock += 4_000
    items[at] = {
      ...items[at]!,
      revision: 2,
      body: {
        kind: 'turn',
        turnId: id,
        state: 'completed',
        userItemId,
        startedAt,
        completedAt: clock,
        outcome: 'success'
      }
    }
    turn = null
  }
  const open = (body: AgentJournalItemBody): void => {
    end()
    clock += 60_000
    const clientMessageId = `${sessionId}-${items.length + 1}`
    const userItemId = `orca:${clientMessageId}`
    const id = `claude:${sessionId}:turn-${items.length + 1}`
    turn = { id, userItemId, startedAt: clock, at: items.length + 1 }
    append(userItemId, body)
    append(id, { kind: 'turn', turnId: id, state: 'running', userItemId, startedAt: clock }, false)
    submissions.push({
      clientMessageId,
      fence: 1,
      payloadFingerprint: clientMessageId,
      dispatchState: 'accepted',
      providerItemId: null,
      reason: null,
      submittedAt: clock,
      resolvedAt: clock,
      submittedSequence: items.length - 1
    })
  }
  const text = (value: string): NativeChatBlock[] => [{ type: 'text', text: value }]

  return {
    items,
    submissions,
    now: () => clock,
    wait: (minutes) => {
      end()
      clock += minutes * 60_000
    },
    person: (value, { blocks = [], typedBy } = {}) =>
      open({
        kind: 'message',
        role: 'user',
        blocks: [...blocks, ...text(value)],
        ...(typedBy ? { typedBy } : {})
      }),
    mail: (...sent) => {
      let banners = ''
      const messages: OrchestrationMailMessage[] = []
      for (const { mail } of sent) {
        const at = banners === '' ? 0 : banners.length + 1
        const { text: banner, content } = mailBanner(mail, at)
        banners += (at === 0 ? '' : '\n') + banner
        messages.push({
          messageId: mail.messageId,
          runId: 'run_sample',
          from: mail.from,
          content
        })
      }
      open({
        kind: 'message',
        role: 'user',
        blocks: text(banners),
        from: {
          kind: 'agent',
          senders: sent.map(({ sender }) => sender),
          orchestration: {
            message: 'mail-notice',
            mailbox: 'run:run_sample',
            dispatchId: null,
            messages
          }
        }
      })
    },
    say: (value) => agentRow({ kind: 'message', role: 'assistant', blocks: text(value) }),
    tool: (name, input, output) =>
      agentRow({
        kind: 'tool-call',
        name,
        input,
        callId: `call-${items.length + 1}`,
        state: 'completed',
        output: { head: output, byteLength: output.length, digest: '', truncated: false }
      }),
    note: (noteId, entries) => agentRow({ kind: 'bot-item-note', noteId, by: 'bot', entries }),
    end
  }
}
