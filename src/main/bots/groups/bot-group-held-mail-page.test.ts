import { afterEach, expect, it, vi } from 'vitest'
import { BOT_ITEM_MAIL_SENDER } from '#shared/bots/items/bot-item-mail-sender'
import type { BotGroup } from '#shared/bots/groups/bot-group'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { selectOwnedMail } from '../../runtime/orchestration/structured-mail-owner-narrowing'
import { BOT_GROUP_MAIL_NEVER_STARTED, settleDeadGroupMailTurns } from './bot-group-dead-mail-turns'
import { room, setup } from './bot-group-recovery.test-fixture'
import { botMailOwner, type BotGroupRuntime } from './bot-group-runtime'

// Later than any check the turns remember, so every read checks again.
const PAST_RECHECK = Date.UTC(2100, 0, 1)

afterEach(() => {
  setStructuredAgentSessionHost(null)
})

function installSendAnswer(
  sendAnswer: (sessionId: string, operationId: string) => Promise<{ kind: string }>
) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: settleDeadGroupMailTurns calls only host.reads.sendAnswer.
  setStructuredAgentSessionHost({ reads: { sendAnswer } } as unknown as StructuredAgentSessionHost)
}

function appendMailLine(
  groups: BotGroupRuntime,
  group: BotGroup,
  mailId: string,
  operationId: string
) {
  const [member] = group.members
  return groups.store.append({
    id: `mail:${member.sessionId}:${mailId}`,
    groupId: group.id,
    author: { kind: 'bot', id: member.botId, name: 'Scout' },
    text: 'Scout read a change to its items: Ship notes',
    createdAt: 1,
    fromItems: true,
    turns: [
      { ...member, botName: 'Scout', agent: 'claude', avatar: null, operationId, mailbox: true }
    ]
  })
}

function heldMail(heldCount: number) {
  const { db, groups, store, append } = setup()
  const group = room()
  const sessionId = group.members[0].sessionId
  append(group, 'op-1')
  store.bindWorker('ctx_bound', 'op-1')
  const mailboxHandle = 'run:release'
  const report = (dispatchId: string) =>
    db.messages.insertMessage({
      from: `dispatch:${dispatchId}`,
      to: mailboxHandle,
      subject: 'Done'
    }).id
  const held = Array.from({ length: heldCount }, () => report('ctx_unbound'))
  const select = (ownerId = sessionId) =>
    selectOwnedMail(
      {
        host: botMailOwner(groups.runtime),
        getMessageWaiters: () => undefined,
        resolveStructuredTarget: () => ({ sessionId: ownerId })
      },
      {
        db,
        sessionId,
        mailboxHandle,
        offerable: () => true,
        reservedTypes: undefined
      }
    )
  return { db, mailboxHandle, report, held, select }
}

it('offers nothing to a chat that lost the mailbox while paging past held mail', async () => {
  const { report, select } = heldMail(50)
  report('ctx_bound')

  expect(await select('other-chat')).toBeNull()
})

it('settles stopped/retired mail turns while holding undelivered or actively retried mail open', async () => {
  const { db, groups, store } = setup({
    parts: { chatHost: { ensureStructuredAgentSessionHost: async () => {} } }
  })
  const group = room()
  const sessionId = group.members[0].sessionId
  const mailboxHandle = 'run:release'
  store.put(group)
  const mailId = db.messages.insertMessage({
    from: BOT_ITEM_MAIL_SENDER,
    to: mailboxHandle,
    subject: 'Ship notes',
    orcaAuthored: 'item-mail'
  }).id
  const line = appendMailLine(groups, group, mailId, 'op-1')
  const sendAnswer = vi.fn(async () => ({ kind: 'refused' }))
  installSendAnswer(sendAnswer)

  // (a) Undelivered unread mail is still owed and must not ask the chat.
  settleDeadGroupMailTurns(groups, [line], PAST_RECHECK)
  await vi.waitFor(() => expect(groups.mailTurnChecks.get('op-1')?.state).toBe('open'))
  expect(sendAnswer).not.toHaveBeenCalled()
  expect(store.message(line.id)?.turns[0].error).toBeUndefined()

  // (b) An active retry under op-2 (stamping delivered_at) before retarget must still hold op-1 open.
  const attempt = {
    mailbox_handle: mailboxHandle,
    message_id: mailId,
    session_id: sessionId,
    operation_id: 'op-2',
    minted_at_ms: 1
  }
  expect(db.structuredMailSends.reserveStructuredMailSend(attempt)).toBe(true)
  settleDeadGroupMailTurns(groups, [line], PAST_RECHECK)
  await vi.waitFor(() => expect(groups.mailTurnChecks.get('op-1')?.state).toBe('open'))
  expect(sendAnswer).not.toHaveBeenCalled()
  expect(store.message(line.id)?.turns[0].error).toBeUndefined()

  // (c) Stop + selectOwnedMail retires the mail (read = 0, delivered_at != null) with no active send.
  expect(db.structuredMailSends.releaseStructuredMailSend(attempt)).toBe(true)
  store.put({
    ...group,
    members: [{ ...group.members[0], stoppedThroughSequence: line.sequence }]
  })
  const offered = await selectOwnedMail(
    {
      host: botMailOwner(groups.runtime),
      getMessageWaiters: () => undefined,
      resolveStructuredTarget: () => ({ sessionId })
    },
    { db, sessionId, mailboxHandle, offerable: () => true, reservedTypes: undefined }
  )
  expect(offered).toEqual([])
  expect(db.inbox.getMessageById(mailId)?.read).toBe(0)
  expect(db.inbox.getMessageById(mailId)?.delivered_at).not.toBeNull()

  settleDeadGroupMailTurns(groups, [line], PAST_RECHECK)
  await vi.waitFor(() =>
    expect(store.message(line.id)?.turns[0].error).toBe(BOT_GROUP_MAIL_NEVER_STARTED)
  )
  expect(store.message(line.id)?.turns[0].failure?.code).toBe('groupMailNeverStarted')
  expect(sendAnswer).toHaveBeenCalledWith(sessionId, 'op-1')
})

it('handles mail retired via retireStructuredMailSend without read=1', async () => {
  const { db, groups, store } = setup({
    parts: { chatHost: { ensureStructuredAgentSessionHost: async () => {} } }
  })
  const group = room()
  const sessionId = group.members[0].sessionId
  const mailboxHandle = 'run:release'
  store.put(group)
  const mailWithdrawn = db.messages.insertMessage({
    from: BOT_ITEM_MAIL_SENDER,
    to: mailboxHandle,
    subject: 'Withdrawn item',
    orcaAuthored: 'item-mail'
  }).id
  const mailRejected = db.messages.insertMessage({
    from: BOT_ITEM_MAIL_SENDER,
    to: mailboxHandle,
    subject: 'Rejected item',
    orcaAuthored: 'item-mail'
  }).id
  const lineWithdrawn = appendMailLine(groups, group, mailWithdrawn, 'op-withdrawn')
  const lineRejected = appendMailLine(groups, group, mailRejected, 'op-rejected')
  for (const [message_id, operation_id] of [
    [mailWithdrawn, 'op-withdrawn'],
    [mailRejected, 'op-rejected']
  ] as const) {
    const row = {
      mailbox_handle: mailboxHandle,
      message_id,
      session_id: sessionId,
      operation_id,
      minted_at_ms: 1
    }
    expect(db.structuredMailSends.reserveStructuredMailSend(row)).toBe(true)
    expect(db.structuredMailSends.retireStructuredMailSend(row, { read: false, taker: null })).toBe(
      true
    )
  }
  installSendAnswer(async (_sessionId, operationId) => ({
    kind: operationId === 'op-withdrawn' ? 'withdrawn' : 'rejected'
  }))

  settleDeadGroupMailTurns(groups, [lineWithdrawn, lineRejected], PAST_RECHECK)
  await vi.waitFor(() =>
    expect(store.message(lineWithdrawn.id)?.turns[0].error).toBe(BOT_GROUP_MAIL_NEVER_STARTED)
  )
  await vi.waitFor(() => expect(groups.mailTurnChecks.get('op-rejected')?.state).toBe('answered'))
  expect(store.message(lineRejected.id)?.turns[0].error).toBeUndefined()
})
