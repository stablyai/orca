import { expect, it, onTestFinished } from 'vitest'
import { agentJournalItemKey } from '../../../shared/agent-session/journal/agent-session-journal-item-key'
import { BOT_ITEM_MAIL_SENDER } from '../../../shared/bots/items/bot-item-mail-sender'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { makeTestBot } from '../core/bot.test-fixture'
import { noteBotGroupMemberReply } from './bot-group-latest'
import { reserveGroupMailTurn } from './bot-group-peer-requests'
import { room, setup } from './bot-group-recovery.test-fixture'
import { reserveGroupTurns } from './bot-group-turn-reservation'
import { groupTurnSnapshot } from '../chats/bot-journal-submission.test-fixture'

const POST = 'op-post'

/** A Claude bot whose room chat runs Claude and holds a pick of Codex. */
function pickedRoom() {
  const bot = makeTestBot({ id: 'scout', name: 'Scout', agent: 'claude' })
  const { db, groups, store } = setup({
    bots: { enabled: () => true, list: () => [bot] },
    ensureStructuredAgentSessionHost: async () => {}
  })
  const group = room()
  store.put(group)
  const ended = groupTurnSnapshot(POST, 'success', {
    kind: 'message',
    role: 'assistant',
    blocks: [{ type: 'text', text: 'Done.' }]
  })
  const turnItemId = agentJournalItemKey({
    provider: 'legacy',
    agent: 'claude',
    sessionId: 'provider-session',
    recordId: 'turn-1'
  })
  const snapshot = {
    ...ended,
    items: ended.items.map((item, index) => ({
      ...item,
      ...(index === 0 ? { itemId: turnItemId } : {}),
      turnScope: { kind: 'turn', turnItemId }
    }))
  }
  const host = {
    deps: {
      store: {
        getRecord: () => ({ provider: 'claude', stagedTargetSelection: { agent: 'codex' } })
      }
    },
    journalReads: async () => ({ operationWindow: async () => ({ snapshot }) })
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reservation and settlement read only these host ports.
  setStructuredAgentSessionHost(host as unknown as StructuredAgentSessionHost)
  onTestFinished(() => setStructuredAgentSessionHost(null))
  return { bot, db, group, groups, store, sessionId: group.members[0].sessionId }
}

it('stamps a post with the pick its chat holds, then with the agent that ran it', async () => {
  const { bot, group, groups, store, sessionId } = pickedRoom()
  const { turns } = await reserveGroupTurns(groups, group, undefined, [bot], [bot.id], () => POST)
  expect(turns).toMatchObject([{ agent: 'codex' }])
  store.append({
    id: 'post',
    groupId: group.id,
    author: { kind: 'owner' },
    text: 'Check',
    createdAt: 1,
    turns
  })
  // The pick was taken back before this turn ran, so Claude answered it.
  await noteBotGroupMemberReply(groups.runtime, sessionId, POST)
  expect(store.operationMessage(POST)?.turns).toMatchObject([{ agent: 'claude', reply: 'Done.' }])
})

it('stamps a turn that mail wakes with the pick its chat holds', () => {
  const { db, groups, store, sessionId } = pickedRoom()
  const run = db.runs.createRun({
    objective: 'Work',
    coordinatorHandle: 'term-1',
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: null
  })
  const mail = db.messages.insertMessage({
    runId: run.id,
    from: BOT_ITEM_MAIL_SENDER,
    orcaAuthored: 'item-mail',
    to: `orca_session_id:${sessionId}`,
    subject: 'Ship notes'
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reservation reads only the notice's session, operation and mail ids.
  reserveGroupMailTurn(groups, {
    sessionId,
    operationId: 'op-mail',
    body: {
      from: { orchestration: { message: 'mail-notice', messages: [{ messageId: mail.id }] } }
    }
  } as never)
  expect(store.operationMessage('op-mail')?.turns).toMatchObject([{ agent: 'codex' }])
})
