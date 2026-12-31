import { expect, it, onTestFinished } from 'vitest'
import {
  agentJournalItemKey,
  agentJournalSubmissionKey
} from '#shared/agent-session/journal/agent-session-journal-item-key'
import { structuredAgentSessionCommandTurn } from '#shared/agent-session/view/structured-agent-session-command-turn-identity'
import { BOT_ITEM_MAIL_SENDER } from '#shared/bots/items/bot-item-mail-sender'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { makeTestBot } from '../core/bot.test-fixture'
import { completedGroupReplies } from './bot-group-completed-replies'
import { noteBotGroupMemberReply } from './bot-group-latest'
import { reserveGroupMailTurn } from './bot-group-peer-requests'
import { room, setup } from './bot-group-recovery.test-fixture'
import { reserveGroupTurns } from './bot-group-turn-reservation'
import { groupTurnSnapshot, journalSubmission } from '../chats/bot-journal-submission.test-fixture'

const POST = 'op-post'

/** The post's turn, as Claude ran and ended it. */
function claudeTurn() {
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
  const items = ended.items.map((item, index) => ({
    ...item,
    ...(index === 0 ? { itemId: turnItemId } : {}),
    turnScope: { kind: 'turn' as const, turnItemId }
  }))
  return { turnItemId, items, submissions: ended.submissions }
}

/** A Claude bot whose room chat runs Claude and holds a pick of Codex. */
function pickedRoom(
  snapshot: Pick<ReturnType<typeof claudeTurn>, 'items' | 'submissions'> = claudeTurn()
) {
  const bot = makeTestBot({ id: 'scout', name: 'Scout', agent: 'claude' })
  const { db, groups, store } = setup({
    bots: { records: { enabled: () => true, list: () => [bot] } },
    parts: { chatHost: { ensureStructuredAgentSessionHost: async () => {} } }
  })
  const group = room()
  store.put(group)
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

/** A /compact turn that ran after `claudeTurn`; its own row names no agent. */
function compactTurn() {
  const { items, submissions } = claudeTurn()
  const command = structuredAgentSessionCommandTurn('op-compact')
  const row = {
    ...items[0],
    itemId: command.itemId,
    sequence: items.length,
    turnScope: { kind: 'turn' as const, turnItemId: command.itemId },
    body: {
      kind: 'turn' as const,
      state: 'completed' as const,
      turnId: command.turnId,
      userItemId: agentJournalSubmissionKey('op-compact'),
      outcome: 'success' as const
    }
  }
  const submission = journalSubmission({
    clientMessageId: 'op-compact',
    answeredInTurn: { via: 'start', turnItemId: command.itemId }
  })
  return { command, items, submissions, row, submission }
}

it('stamps a command with the agent that ran it, not the pick it leaves waiting', async () => {
  const { command, items, submissions, row, submission } = compactTurn()
  const { group, groups, store, sessionId } = pickedRoom({
    items: [...items, row],
    submissions: [...submissions, submission]
  })
  store.append({
    id: 'compact',
    groupId: group.id,
    author: { kind: 'owner' },
    text: '/compact',
    command: { name: 'compact' },
    createdAt: 1,
    turns: [
      {
        ...group.members[0],
        botName: 'Scout',
        avatar: null,
        agent: 'codex',
        operationId: 'op-compact'
      }
    ]
  })
  await noteBotGroupMemberReply(groups.runtime, sessionId, command.turnId)
  expect(store.operationMessage('op-compact')?.turns).toMatchObject([
    { agent: 'claude', outcome: 'success' }
  ])
})

it('stamps a command with the agent it runs on when no row in reach names one', async () => {
  const { command, row, submission } = compactTurn()
  const { bot, group, groups, store, sessionId } = pickedRoom({
    items: [row],
    submissions: [submission]
  })
  const { turns } = await reserveGroupTurns(
    groups,
    group,
    undefined,
    [bot],
    [bot.id],
    () => 'op-compact',
    { isCommand: true }
  )
  store.append({
    id: 'compact',
    groupId: group.id,
    author: { kind: 'owner' },
    text: '/compact',
    command: { name: 'compact' },
    createdAt: 1,
    turns
  })
  await noteBotGroupMemberReply(groups.runtime, sessionId, command.turnId)
  expect(store.operationMessage('op-compact')?.turns).toMatchObject([
    { agent: 'claude', outcome: 'success' }
  ])
})

it('stamps mail that recovery settles with the agent whose turn it joined', async () => {
  const { turnItemId, items, submissions } = claudeTurn()
  const { group, groups, store } = pickedRoom({
    items,
    submissions: [
      ...submissions,
      journalSubmission({
        clientMessageId: 'op-mail',
        answeredInTurn: { via: 'steer', turnItemId }
      })
    ]
  })
  const mail = store.append({
    id: 'mail',
    groupId: group.id,
    author: { kind: 'bot', id: 'scout', name: 'Scout' },
    text: '',
    createdAt: 1,
    turns: [
      {
        ...group.members[0],
        botName: 'Scout',
        avatar: null,
        agent: 'codex',
        operationId: 'op-mail',
        mailbox: true,
        placed: true
      }
    ]
  })
  await completedGroupReplies(groups, [mail], { groupId: group.id })
  expect(store.message('mail')?.turns).toMatchObject([{ agent: 'claude', openerKeepsTurn: true }])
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
