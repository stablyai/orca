// The owner's call on question re-check wakes: a turn only re-check mail opened ends as no news (no
// unread mark, no desktop or phone notice, failed or not, NO_REPLY or not), while a tool prompt it
// raises still reaches the owner. Read through the host's real turn-end rule and attention verdict.
import { expect, it } from 'vitest'
import type { AgentJournalRenderItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import { agentSessionAttentionNews } from '../../shared/agent-session/view/agent-session-attention'
import { BOT_ITEM_MAIL_SENDER } from '../../shared/bots/bot-item-mail-sender'
import {
  botItemAskRecheckMailId,
  isBotItemAskRecheckTurn
} from '../../shared/bots/bot-item-ask-recheck-mail'
import { journalTurnInputMail } from '../native-chat/agent-session-journal/journal-sql-status-requests'
import { StructuredAgentSessionSavedStatus } from '../native-chat/agent-session-wire/observations/structured-agent-session-saved-status'
import type { StructuredAgentSessionStatusState } from '../native-chat/agent-session-wire/observations/structured-agent-session-status-journal-projection'
import { withHostTurnEnd } from '../native-chat/agent-session-wire/observations/structured-agent-session-turn-end-policy'

const RECHECK = botItemAskRecheckMailId('item-uid', 41)
const scope = { executionHostId: 'local', workspaceId: 'bot-home' }

/** The bot host's turn-end rule as its wiring composes it, a look-around's aside. */
const quietEnd = (
  _outcome: 'success' | 'failure',
  _limited?: boolean,
  mail?: readonly string[]
): boolean => isBotItemAskRecheckTurn(mail)

function settled(outcome: 'success' | 'failure', openerMail?: readonly string[]) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the rule reads only these fields.
  return {
    summary: { status: 'idle', latestPrompt: '', turnOutcome: outcome },
    latestRequest: { kind: 'turn', id: 't1', turnState: 'completed', outcome, settledAt: 1 },
    ...(openerMail ? { openerMail } : {})
  } as unknown as StructuredAgentSessionStatusState
}

function news(state: StructuredAgentSessionStatusState, awaitingUser = false) {
  const outcome = state.latestRequest?.outcome ?? 'success'
  return agentSessionAttentionNews({
    type: 'completion',
    completion: {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the verdict fields are read.
      scope: scope as never,
      sessionId: 'home',
      turnId: 't1',
      outcome,
      completedAt: 1,
      ...(awaitingUser ? { awaitingUser: true as const } : {}),
      ...(withHostTurnEnd(state, quietEnd).quiet ? { quiet: true as const } : {})
    }
  })
}

it('ends a re-check turn as no news, failed or with words, while other turns stay news', () => {
  // A non-compliant answer and a failed turn: neither marks unread nor notifies.
  expect(news(settled('success', [RECHECK]))).toBeNull()
  expect(news(settled('failure', [RECHECK]))).toBeNull()
  // The owner's own turn, and mail that is not only a re-check, are news as before.
  expect(news(settled('success'))).toEqual({ agentState: 'done', outcome: 'success' })
  expect(news(settled('failure', [RECHECK, 'msg_report_1']))).toEqual({
    agentState: 'done',
    outcome: 'failure'
  })
})

it('still forwards a tool prompt a re-check turn raises', () => {
  expect(news(settled('success', [RECHECK]), true)).toEqual({
    agentState: 'blocked',
    outcome: 'success'
  })
  expect(
    agentSessionAttentionNews({
      type: 'prompt',
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a prompt edge is news whatever its body.
      prompt: { scope, sessionId: 'home', promptId: 'p1' } as never
    })
  ).toEqual({ agentState: 'blocked' })
})

function mailBody(...messageIds: string[]): AgentJournalRenderItem['body'] {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a mail notice as the journal keeps it.
  return {
    kind: 'message',
    role: 'user',
    blocks: [],
    from: {
      kind: 'agent',
      senders: [],
      orchestration: {
        message: 'mail-notice',
        mailbox: 'orca_session_id:home',
        dispatchId: null,
        messages: messageIds.map((messageId) => ({
          messageId,
          runId: 'run',
          from: BOT_ITEM_MAIL_SENDER
        }))
      }
    }
  } as unknown as AgentJournalRenderItem['body']
}

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a typed message carries no source.
const typed = {
  kind: 'message',
  role: 'user',
  blocks: []
} as unknown as AgentJournalRenderItem['body']

function journalItem(itemId: string, sequence: number, body: AgentJournalRenderItem['body']) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only id, sequence and body are read.
  return { itemId, sequence, body } as unknown as AgentJournalRenderItem
}

it('reads what a turn took in: re-check mail only, unless a person or other mail was steered in', () => {
  const opener = journalItem('mail-1', 3, mailBody(RECHECK))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a turn row names its opener by item id.
  const turn = journalItem('turn-1', 4, {
    kind: 'turn',
    turnId: 't1',
    state: 'completed',
    userItemId: 'mail-1'
  } as unknown as AgentJournalRenderItem['body'])
  const itemOf = (id: string) => (id === 'mail-1' ? opener : null)
  expect(journalTurnInputMail(turn, itemOf, () => [])).toEqual([RECHECK])
  // The owner steered a message into the running re-check: it is the owner's turn too.
  const steered = journalTurnInputMail(turn, itemOf, () => [typed])
  expect(steered).toBeUndefined()
  expect(news(settled('success', steered))).toEqual({ agentState: 'done', outcome: 'success' })
  // Other mail steered in: not a re-check only.
  const mixed = journalTurnInputMail(turn, itemOf, () => [mailBody('msg_report_1')])
  expect(news(settled('failure', mixed))).toEqual({ agentState: 'done', outcome: 'failure' })
  // A person's message opened it: no mail.
  expect(
    journalTurnInputMail(
      turn,
      () => journalItem('mail-1', 3, typed),
      () => []
    )
  ).toBeUndefined()
})

it('reads a refused re-check send by its own message, so its failure stays quiet', () => {
  const refused = journalItem('send-1', 7, mailBody(RECHECK))
  const mail = journalTurnInputMail(
    refused,
    (id) => (id === 'send-1' ? refused : null),
    () => []
  )
  expect(mail).toEqual([RECHECK])
  expect(news(settled('failure', mail))).toBeNull()
})

it('keeps the saved turn (chat lists, Recent Chats, previews) when only a re-check ran', async () => {
  const writes: unknown[] = []
  const saved = new StructuredAgentSessionSavedStatus(() => ({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the observer reads and writes the record only.
    store: {
      getRecord: () => null,
      updateRecord: async (_id: string, change: unknown) => {
        writes.push(change)
      }
    } as never,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: no warning is expected.
    logger: { warn: () => {} } as never
  }))
  const summary = {
    sessionId: 'home',
    workspaceId: 'bot-home',
    agent: 'claude',
    status: 'idle',
    latestPrompt: 'Review #51618',
    turnOutcome: 'success',
    statusStartedAt: 100,
    updatedAt: 100
  } as const
  saved.observe({ ...summary, backgroundTurn: true })
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(writes).toEqual([])
  saved.observe(summary)
  await new Promise((resolve) => setTimeout(resolve, 0))
  expect(writes).toHaveLength(1)
})
