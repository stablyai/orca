import { expect, it, vi } from 'vitest'
import { BOT_ITEM_MAIL_SENDER } from '../../../shared/bots/items/bot-item-mail-sender'
import { UnreadableBotGroupError } from '../../runtime/orchestration/db/bot-groups/bot-group-store-db'
import { selectOwnedMail } from '../../runtime/orchestration/structured-mail-owner-narrowing'
import { resumeBotGroupReplies } from './bot-group-latest'
import { botMailOwner } from './bot-group-runtime'
import { busy, room, setup } from './bot-group-recovery.test-fixture'
import type { GroupJournal } from '../../../shared/bots/groups/bot-group-turn-takeovers'
import { groupTurnSnapshot } from '../chats/bot-journal-submission.test-fixture'

const sleep = vi.hoisted(() => vi.fn(async () => {}))
const lastTurns = vi.hoisted(() =>
  vi.fn(async (): Promise<{ snapshot: GroupJournal }> => ({
    snapshot: { items: [], submissions: [] }
  }))
)
vi.mock('node:timers/promises', async (load) => ({
  ...(await load<Record<string, unknown>>()),
  setTimeout: sleep
}))

vi.mock('../hosts/bot-structured-host', async (load) => ({
  ...(await load<Record<string, unknown>>()),
  requireStructuredHost: async () => ({
    journalReads: () => ({
      operationSent: async () => true,
      operationWindow: ({ turnIds }: { turnIds?: string[] }) =>
        turnIds ? ended(turnIds[0]!) : lastTurns()
    })
  })
}))

const ended = async (id: string) => ({
  snapshot: groupTurnSnapshot(id, 'success', {
    kind: 'message',
    role: 'assistant',
    blocks: [{ type: 'text', text: 'Ready' }]
  })
})

it('rejects another room stored under the requested key before deletion or admission', () => {
  const { db, groups, store, append } = setup()
  const group = room()
  append({ ...group, id: 'stale' })
  store.put(group)
  db.db.prepare("UPDATE bot_groups SET record = ? WHERE id = 'stale'").run(JSON.stringify(group))
  expect(() => store.get('stale')).toThrow(UnreadableBotGroupError)
  expect(() => groups.assertQueuedMessageAllowed(group.members[0].sessionId, 'stale')).toThrow(
    UnreadableBotGroupError
  )
  expect(store.get(group.id)).toEqual(group)
  expect(store.message('stale')?.turns[0].error).toBeUndefined()
})

it('recovers only verified rooms and preserves unreadable rows until repair', async () => {
  const { db, groups, store, append } = setup()
  for (const id of ['json', 'schema', 'copy', 'deleted', 'release']) {
    const group = room(id)
    const post = append(group)
    if (id === 'deleted') {
      db.db.exec("DELETE FROM bot_groups WHERE id = 'deleted'")
    }
    store.reserveReplyIntent({
      groupId: id,
      threadId: undefined,
      sessionId: group.members[0].sessionId,
      turnId: id,
      after: post.sequence,
      reply: store.reserveReplyOrder(),
      endedAt: 20
    })
  }
  const damage = db.db.prepare('INSERT OR REPLACE INTO bot_groups VALUES (?, ?)')
  damage.run('json', '{')
  damage.run('schema', JSON.stringify({ ...room('schema'), revision: 0 }))
  damage.run('copy', JSON.stringify(room()))
  const recover = async () => {
    groups.resumePending(() => true)
    await resumeBotGroupReplies(groups, () => true)
    await vi.waitFor(() => expect(groups.deliveries.size).toBe(0))
  }
  await recover()
  expect(store.message('release')?.turns[0].reply).toBe('Ready')
  expect(store.pendingReplyIntents(0).map((i) => i.groupId)).toEqual(['json', 'schema', 'copy'])
  expect(
    store
      .pending()
      .map(({ message }) => message.id)
      .sort()
  ).toEqual(['copy', 'json', 'schema'])
  for (const id of ['json', 'schema', 'copy']) {
    expect(store.message(id)?.turns[0].error).toBeUndefined()
    store.put(room(id))
  }
  await recover()
  expect(store.pending()).toEqual([])
  expect(store.pendingReplyIntents(0)).toEqual([])
  expect(store.message('json')?.turns[0].reply).toBe('Ready')
})

it('looks for a lost end again until the chat it is in can be read', async () => {
  const { groups, store, append } = setup()
  const post = append(room())
  store.update({ ...post, turns: [{ ...post.turns[0]!, placed: true }] })
  const { snapshot } = await ended('release')
  lastTurns.mockRejectedValueOnce(new Error('unreadable')).mockResolvedValueOnce({ snapshot })
  await resumeBotGroupReplies(groups, () => true)
  expect(store.message('release')?.turns[0]!.reply).toBe('Ready')
})

it('reoffers the same item mailbox through six busy membership scans and a rehold', async () => {
  const group = room()
  const sessionId = group.members[0].sessionId
  const mailboxHandle = 'run:release'
  const reoffered = Promise.withResolvers<string[]>()
  const { db, groups, store } = setup({
    redriveVerifiedGroupMail: (session: string, handles: ReadonlySet<string>) => {
      for (const handle of handles) {
        void offer(session, handle).then((messages) => {
          if (messages?.length) {
            reoffered.resolve(messages.map(({ id }) => id))
          }
        })
      }
    }
  })
  store.put(group)
  const mail = db.messages.insertMessage({
    from: BOT_ITEM_MAIL_SENDER,
    orcaAuthored: 'item-mail',
    to: mailboxHandle,
    subject: 'Check'
  })
  const host = botMailOwner(groups.runtime)
  function offer(session: string, handle: string) {
    return selectOwnedMail(
      {
        host,
        getMessageWaiters: () => undefined,
        resolveStructuredTarget: () => ({ sessionId: session })
      },
      {
        db,
        sessionId: session,
        mailboxHandle: handle,
        offerable: () => true,
        reservedTypes: undefined
      }
    )
  }
  const lookup = store.memberOf.bind(store)
  vi.spyOn(store, 'memberOf')
    .mockImplementationOnce(lookup)
    .mockImplementationOnce(busy)
    .mockImplementationOnce(lookup)
    .mockImplementationOnce(busy)
  expect(await offer(sessionId, mailboxHandle)).toEqual([])
  const list = vi.spyOn(store, 'list')
  for (let i = 0; i < 6; i++) {
    list.mockImplementationOnce(busy)
  }
  expect(db.inbox.getUndeliveredUnreadMessages(mailboxHandle).map(({ id }) => id)).toEqual([
    mail.id
  ])
  expect(await reoffered.promise).toEqual([mail.id])
})
