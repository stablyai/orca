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
import { journalTurnOpenerMail } from '../native-chat/agent-session-journal/journal-sql-status-requests'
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

it('reads the opener mail from the turn row of a mail-woken turn', () => {
  const opener = {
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
        messages: [{ messageId: RECHECK, runId: 'run', from: BOT_ITEM_MAIL_SENDER }]
      }
    }
  } as unknown as AgentJournalRenderItem['body']
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a turn row names its opener by item id.
  const turn = {
    itemId: 'turn-1',
    body: { kind: 'turn', turnId: 't1', state: 'completed', userItemId: 'mail-1' }
  } as unknown as AgentJournalRenderItem
  const bodies = (id: string) => (id === 'mail-1' ? opener : null)
  expect(journalTurnOpenerMail(turn, bodies)).toEqual([RECHECK])
  // A person's message opened it: no mail.
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a typed message carries no source.
  const typed = {
    kind: 'message',
    role: 'user',
    blocks: []
  } as unknown as AgentJournalRenderItem['body']
  expect(journalTurnOpenerMail(turn, (id) => (id === 'mail-1' ? typed : null))).toBeUndefined()
})
