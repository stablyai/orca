import { expect, it, vi } from 'vitest'
import { BOT_ITEM_MAIL_SENDER } from '../../../shared/bots/items/bot-item-mail-sender'
import { UnreadableBotGroupError } from '../../runtime/orchestration/db/bot-groups/bot-group-store-db'
import { selectOwnedMail } from '../../runtime/orchestration/structured-mail-owner-narrowing'
import { resumeBotGroupReplies } from './bot-group-latest'
import { botMailOwner } from './bot-group-runtime'
import { NO_MOVING_BOTS } from '../move/no-moving-bots.test-fixture'
import { busy, room, setup } from './bot-group-recovery.test-fixture'
import type { GroupJournal } from '#shared/bots/groups/bot-group-turn-takeovers'
import { groupTurnSnapshot } from '../chats/bot-journal-submission.test-fixture'

const sleep = vi.hoisted(() => vi.fn(async () => {}))
const lastTurns = vi.hoisted(() =>
  vi.fn(async (_sessionId: string): Promise<{ snapshot: GroupJournal }> => ({
    snapshot: { items: [], submissions: [] }
  }))
)
const operationSent = vi.hoisted(() => vi.fn(async () => true))
const sendTurn = vi.hoisted(() => vi.fn(async () => ({ kind: 'sent' })))
vi.mock('./bot-group-follow-up-delivery', async (load) => ({
  ...(await load<Record<string, unknown>>()),
  sendGroupTurnInMode: sendTurn
}))
vi.mock('node:timers/promises', async (load) => ({
  ...(await load<Record<string, unknown>>()),
  setTimeout: sleep
}))

vi.mock('../hosts/bot-structured-host', async (load) => ({
  ...(await load<Record<string, unknown>>()),
  requireStructuredHost: async () => ({
    deps: { store: { requireWritableRecord: () => ({ lease: { runtimeFence: 1 } }) } },
    journalReads: (sessionId: string) => ({
      operationSent,
      operationWindow: ({ turnIds }: { turnIds?: string[] }) =>
        turnIds ? ended(turnIds[0]!) : lastTurns(sessionId)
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
  const scout = { id: 'scout', name: 'Scout', avatar: null, agent: 'claude' as const }
  const { db, groups, store, append } = setup({
    bots: { records: { departures: NO_MOVING_BOTS, enabled: () => true, list: () => [scout] } }
  })
  const atlas = {
    environmentId: 'env-s',
    botId: 'atlas',
    chatSessionId: '55555555-5555-4555-8555-555555555555',
    computer: 'Build Box',
    joinedAfter: 0,
    name: 'Atlas',
    avatar: null,
    agent: 'claude' as const
  }
  const withRemote = (id: string) => ({ ...room(id), remoteMembers: [atlas] })
  for (const id of ['json', 'schema', 'copy', 'deleted', 'release']) {
    const group = withRemote(id)
    const post = append(group)
    const requestId = `q-${id}`
    const reply = { kind: 'answer' as const, text: '@Scout check' }
    store.update({ ...post, remoteAsks: [{ ...atlas, requestId, state: 'sent', reply }] })
    const mail = db.messages.insertMessage({
      from: 'Atlas',
      to: `bot-group-room:${id}`,
      subject: 'Re',
      body: '@Scout check'
    })
    store.reserveRemoteHandOff({ mailId: mail.id, groupId: id, messageId: post.id, requestId })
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
  expect(store.message('handoff:q-release:scout')?.text).toBe('Atlas asked Scout')
  expect(store.pendingReplyIntents(0).map((i) => i.groupId)).toEqual(['json', 'schema', 'copy'])
  expect(store.pendingRemoteHandOffs(0).map((i) => i.groupId)).toEqual(['json', 'schema', 'copy'])
  expect(
    store
      .pending()
      .map(({ message }) => message.id)
      .sort()
  ).toEqual(['copy', 'json', 'schema'])
  for (const id of ['json', 'schema', 'copy']) {
    expect(store.message(id)?.turns[0].error).toBeUndefined()
    store.put(withRemote(id))
  }
  await recover()
  expect(store.pending()).toEqual([])
  expect(store.pendingReplyIntents(0)).toEqual([])
  expect(store.pendingRemoteHandOffs(0)).toEqual([])
  expect(store.message('json')?.turns[0].reply).toBe('Ready')
  expect(store.message('handoff:q-json:scout')?.text).toBe('Atlas asked Scout')
})

// Left to the move, the bot leaves the room with the post unanswered; settled, nobody answers it here.
it('ends the move of the bot that a post asks, and sends it once the bot stays', async () => {
  const leaving = new Set(['scout'])
  const turnsAway = vi.fn(() => true)
  const list = () => [
    { id: 'scout', name: 'Scout', avatar: null, agent: 'claude', hostId: 'local' }
  ]
  const departures = { leaving: () => leaving, turnsAway }
  const { groups, store } = setup({
    bots: { records: { departures, assertEnabled: () => {}, enabled: () => true, list } }
  })
  store.put(room())
  await groups.send({ groupId: 'release', messageId: 'post', text: 'Ready?', revision: 1 })
  expect(turnsAway).toHaveBeenCalledWith('scout')
  await vi.waitFor(() => expect(groups.deliveries.size).toBe(0))
  expect(store.pending()).toHaveLength(1)
  expect(sendTurn).not.toHaveBeenCalled()
  leaving.clear()
  operationSent.mockResolvedValueOnce(false)
  groups.resumePending(() => true)
  await vi.waitFor(() => expect(store.pending()).toEqual([]))
  expect(sendTurn).toHaveBeenCalledOnce()
  expect(store.message('post')?.turns[0].error).toBeUndefined()
})

it('reads an unreadable chat once more, then places its room by when its turns ended', async () => {
  const { groups, store, append } = setup()
  const placed = (id: string) => {
    const post = append(room(id))
    const saved = { ...post, turns: [{ ...post.turns[0]!, placed: true as const }] }
    store.update(saved)
    return saved
  }
  placed('copy')
  const { sequence: _, ...post } = placed('json')
  const release = room()
  release.members.push({ botId: 'guide', sessionId: 'bot-group-member-early' })
  store.put(release)
  const turns = release.members.map((member, index) => ({
    ...post.turns[0]!,
    ...member,
    operationId: ['release', 'early'][index]!
  }))
  store.append({ ...post, id: 'release', groupId: 'release', turns })
  store.append({ ...post, id: 'aside', groupId: 'release', turns: [] })
  const endedAt = new Map([
    ['release', 30],
    ['early', 10],
    ['copy', 20]
  ])
  const unreadable = new Set(['early', 'json'])
  lastTurns.mockImplementation(async (sessionId) => {
    const id = sessionId.replace('bot-group-member-', '')
    if (unreadable.has(id)) {
      throw new Error('unreadable')
    }
    const { snapshot } = await ended(id)
    const [end] = snapshot.items
    if (end?.body.kind === 'turn') {
      end.body.completedAt = endedAt.get(id)
    }
    return { snapshot }
  })
  const answers = () => store.messages('release').flatMap(({ turns }) => turns)
  sleep.mockClear().mockImplementationOnce(async () => {
    expect(store.message('copy')?.turns[0]!.reply).toBe('Ready')
    expect(answers().every(({ reply }) => reply === undefined)).toBe(true)
    unreadable.delete('early')
    // A save that failed meanwhile asks this run for a retry.
    await resumeBotGroupReplies(groups, () => true, false)
  })
  sleep.mockImplementationOnce(async () => {
    expect(answers().filter(({ reply }) => reply)).toHaveLength(2)
  })
  await resumeBotGroupReplies(groups, () => true)
  expect(answers().flatMap(({ reply, operationId }) => (reply ? [operationId] : []))).toEqual([
    'early',
    'release'
  ])
  expect(store.message('json')?.turns[0]!.reply).toBeUndefined()
  expect(sleep).toHaveBeenCalledTimes(2)
})

it('reoffers the same item mailbox through six busy membership scans and a rehold', async () => {
  const group = room()
  const sessionId = group.members[0].sessionId
  const mailboxHandle = 'run:release'
  const reoffered = Promise.withResolvers<string[]>()
  const { db, groups, store } = setup({
    bots: {
      redriveVerifiedGroupMail: (session: string, handles: ReadonlySet<string>) => {
        for (const handle of handles) {
          void offer(session, handle).then((messages) => {
            if (messages?.length) {
              reoffered.resolve(messages.map(({ id }) => id))
            }
          })
        }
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
