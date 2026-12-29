import { expect, it, onTestFinished, vi } from 'vitest'
import { groupTurnSnapshot } from '../chats/bot-journal-submission.test-fixture'
import { resumeBotGroupReplies } from './bot-group-latest'
import { botGroupContext, findBotGroupRoomOfSession } from '#shared/bots/groups/bot-group'
import { reduceBotGroupTranscript } from '#shared/bots/groups/bot-group-transcript'
import { createBotGroupThread, updateBotGroup } from './bot-group-membership'
import { room, setup } from './bot-group-recovery.test-fixture'
import { BotGroupStore } from './bot-group-store'

const { close, start, working, queued } = vi.hoisted(() => ({
  close: vi.fn(),
  start: vi.fn(async () => [{ botId: 'scout', sessionId: 'new-session' }]),
  queued: vi.fn(() => false),
  working: vi.fn(() => false)
}))
vi.mock('./bot-group-member-sessions', () => ({ startMembers: start, closeSessions: close }))
vi.mock('../hosts/bot-structured-host', async (load) => ({
  ...(await load<Record<string, unknown>>()),
  requireStructuredHost: async () => ({
    deps: {
      journalDatabase: {
        readers: {
          point: async ({ operation }: { operation: { kind: string } }) =>
            operation.kind === 'queue'
              ? { kind: 'queue', result: { kind: 'list', cards: queued() ? [{}] : [] } }
              : { kind: 'input-read', result: { kind: 'pending-submissions', submissions: [] } }
        }
      }
    },
    journalReads: () => ({
      operationWindow: async () => ({
        snapshot: groupTurnSnapshot('op', 'success', {
          kind: 'message',
          role: 'assistant',
          blocks: [{ type: 'text', text: 'Done' }]
        })
      })
    }),
    publishedWork: () => undefined,
    currentWork: async () => ({ working, hasActionablePrompt: () => false }),
    hasChildWorkOpen: () => false,
    readStatusSummary: () => undefined
  })
}))

const archive = { revision: 1, title: 'Previous main' }
function seeded(listAutomations: () => unknown[] = () => []) {
  vi.clearAllMocks()
  start.mockReset()
  const { groups, store, append, db } = setup({
    parts: { commands: { automations: { list: listAutomations } } },
    bots: {
      records: {
        assertEnabled() {},
        enabled: () => true,
        list: () => [
          { id: 'scout', name: 'Scout', hostId: 'local' },
          { id: 'nova', hostId: 'local' }
        ]
      }
    }
  })
  const side = { id: 'side', createdAt: 12, members: room('side').members }
  const group = { ...room(), threads: [side], formerSessionIds: ['earlier-seat'] }
  const old = append(group, 'op')
  store.setSidebarOrder(group.id, 8)
  store.setLatest(group.id, { authorName: null, text: old.text, at: 1 }, { post: old.sequence })
  store.append({
    id: 'another',
    groupId: group.id,
    threadId: side.id,
    text: 'Separate',
    author: { kind: 'owner' },
    createdAt: 2,
    turns: []
  })
  store.bindWorker('worker', 'op')
  store.bindPeerMail('mail', 'op')
  return { groups, store, group, old, side, db }
}

it('keeps old messages, sessions and work in a thread without replaying them in the new main room', async () => {
  const { groups, store, group, old, side } = seeded()
  store.delivered(['op'])
  const before = groups.read({ groupId: group.id })
  const { group: fresh, threadId } = await createBotGroupThread(groups, group.id, archive)
  expect(store.listing()[0].sidebarOrder).toBe(8)
  expect(store.listing()[0].latest).toBeUndefined()
  expect(store.roomMessages(group.id, undefined)).toEqual([])
  expect(fresh).toMatchObject({
    ...room(),
    revision: 2,
    members: [{ botId: 'scout', sessionId: 'new-session' }]
  })
  expect(fresh.formerSessionIds).toBeUndefined()
  expect(fresh.threads).toEqual([
    side,
    expect.objectContaining({
      id: threadId,
      title: archive.title,
      archivedMain: true,
      members: group.members,
      formerSessionIds: group.formerSessionIds
    })
  ])
  expect(store.memberOf(group.members[0].sessionId)?.threadId).toBe(threadId)
  expect(findBotGroupRoomOfSession([fresh], 'earlier-seat')?.threadId).toBe(threadId)
  expect(store.memberOf('new-session')?.threadId).toBeUndefined()
  expect(store.roomMessages(group.id, side.id).map((post) => post.id)).toEqual(['another'])
  expect(store.roomMessages(group.id, threadId)).toMatchObject([
    { id: old.id, sequence: old.sequence, text: old.text }
  ])
  expect(store.operationMessage('op')?.threadId).toBe(threadId)
  expect(store.workerOperation('worker')).toBe('op')
  expect(store.peerMailOperation('mail')).toBe('op')
  const after = groups.read({ groupId: group.id })
  expect(botGroupContext(after.messages, new Map(), fresh.members[0])).toBe('[]')
  expect(reduceBotGroupTranscript(before, { kind: 'recent', page: after })?.messages).toEqual([])
  await expect(createBotGroupThread(groups, group.id, archive)).rejects.toMatchObject({
    data: { botFailure: { code: 'groupChanged' } }
  })
})

it('keeps a reply that ended during the last idle check out of the fresh preview on recovery', async () => {
  const { groups, store, group, old } = seeded()
  store.delivered(['op'])
  const clock = vi.spyOn(Date, 'now').mockReturnValue(10)
  onTestFinished(() => clock.mockRestore())
  start.mockImplementationOnce(async () => {
    queued.mockImplementationOnce(() => {
      clock.mockReturnValue(20)
      store.reserveReplyIntent({
        groupId: group.id,
        threadId: undefined,
        sessionId: group.members[0].sessionId,
        turnId: 'op',
        after: old.sequence,
        reply: store.reserveReplyOrder(),
        endedAt: Date.now()
      })
      return false
    })
    return [{ botId: 'scout', sessionId: 'new-session' }]
  })
  const { threadId } = await createBotGroupThread(groups, group.id, archive)
  await resumeBotGroupReplies(groups, () => true, false)
  expect(store.roomMessages(group.id, threadId)[0].turns[0].reply).toBe('Done')
  expect(store.listing()[0].latest).toBeUndefined()
})

it('preserves room keys across a second reset and a cold read of an outstanding reply', async () => {
  const { groups, store, group, old, db } = seeded()
  store.delivered(['op'])
  const first = await createBotGroupThread(groups, group.id, archive)
  const post = store.append({
    id: 'middle',
    groupId: group.id,
    text: 'Middle',
    author: { kind: 'owner' },
    createdAt: 10,
    turns: []
  })
  store.setLatest(group.id, { authorName: null, text: post.text, at: 10 }, { post: post.sequence })
  store.reserveReplyIntent({
    groupId: group.id,
    threadId: undefined,
    sessionId: first.group.members[0].sessionId,
    turnId: 'late',
    after: post.sequence,
    reply: store.reserveReplyOrder(),
    endedAt: 11
  })
  start.mockResolvedValueOnce([{ botId: 'scout', sessionId: 'third' }])
  const second = await createBotGroupThread(groups, group.id, { revision: 2, title: 'Middle' })
  const reopened = new BotGroupStore(db.db)
  expect(reopened.pendingReplyIntents(0)[0].threadId).toBe(second.threadId)
  reopened.update({ ...post, text: 'Late edit' })
  expect(reopened.roomMessages(group.id, second.threadId)[0].text).toBe('Late edit')
  expect(reopened.roomMessages(group.id, first.threadId)[0].id).toBe(old.id)
  expect(reopened.roomMessages(group.id, undefined)).toEqual([])
  expect(reopened.listing()[0].latest).toBeUndefined()
  expect(reopened.memberOf('third')?.group.id).toBe(group.id)
})

it('does not take a legacy main reply for the other room its position points to', async () => {
  const { groups, store, group, db } = seeded()
  store.delivered(['op'])
  const anchor = store.message('another')!
  store.setLatest(
    group.id,
    { authorName: 'Scout', text: 'Old answer', at: 3 },
    { after: anchor.sequence, reply: 3 }
  )
  // An older host recorded the reply order but not the room the reply came from.
  db.db
    .prepare(
      "UPDATE bot_group_sidebar SET latest = json_remove(latest, '$.threadId') WHERE group_id = ?"
    )
    .run(group.id)
  expect(store.listing()[0].latest?.text).toBe('Old answer')
  await createBotGroupThread(groups, group.id, archive)
  expect(store.listing()[0].latest).toBeUndefined()
})

it('keeps a side reply anchored after a main post and excludes later arrivals from the old main chat', async () => {
  const { groups, store, group, old, side } = seeded()
  store.delivered(['op'])
  store.setLatest(
    group.id,
    { authorName: 'Scout', text: 'Side reply', at: 3 },
    { after: old.sequence, reply: 3, threadId: side.id }
  )
  const { threadId } = await createBotGroupThread(groups, group.id, archive)
  expect(store.listing()[0].latest?.text).toBe('Side reply')
  let id = 0
  start.mockImplementation(async () => [{ botId: 'nova', sessionId: `nova-${++id}` }])
  await updateBotGroup(groups, {
    groupId: group.id,
    revision: 2,
    botIds: ['scout', 'nova'],
    replyMode: { kind: 'bot', botId: 'nova' }
  })
  expect(store.room(group.id, side.id).members.map((seat) => seat.botId)).toEqual(['scout', 'nova'])
  const archived = store.room(group.id, threadId)
  expect(archived.members).toEqual(group.members)
  expect(archived.replyMode).toEqual({ kind: 'mentions' })
})

it('does not strand a paused automation that became bound while the fresh sessions were starting', async () => {
  let bound = false
  const { groups, store, group } = seeded(() =>
    bound
      ? [
          {
            name: 'Daily notes',
            enabled: false,
            bot: { botId: 'scout', runsIn: 'chat', chat: { sessionId: 'bot-group-member-release' } }
          }
        ]
      : []
  )
  store.delivered(['op'])
  start.mockImplementationOnce(async () => {
    bound = true
    return [{ botId: 'scout', sessionId: 'unused' }]
  })
  const refusal = {
    data: { botFailure: { code: 'groupMainHasAutomation', params: { name: 'Daily notes' } } }
  }
  await expect(createBotGroupThread(groups, group.id, archive)).rejects.toMatchObject(refusal)
  await expect(createBotGroupThread(groups, group.id, archive)).rejects.toMatchObject(refusal)
  expect(store.roomMessages(group.id, undefined).map((post) => post.text)).toEqual(['Check'])
  expect(store.get(group.id)).toEqual(group)
})

it('refuses an outstanding send, a queued card or a running turn before starting any sessions', async () => {
  const { groups, store, group } = seeded()
  const busy = { data: { botFailure: { code: 'groupMainBusy' } } }
  await expect(createBotGroupThread(groups, group.id, archive)).rejects.toMatchObject(busy)
  store.delivered(['op'])
  queued.mockReturnValueOnce(true)
  await expect(createBotGroupThread(groups, group.id, archive)).rejects.toMatchObject(busy)
  working.mockReturnValueOnce(true)
  await expect(createBotGroupThread(groups, group.id, archive)).rejects.toMatchObject(busy)
  expect(start).not.toHaveBeenCalled()
  expect(store.get(group.id)).toEqual(group)
})

it('rolls back the old messages and closes only the fresh seats if the group write fails', async () => {
  const { groups, store, group, old } = seeded()
  store.delivered(['op'])
  vi.spyOn(store, 'put').mockImplementationOnce(() => {
    throw new Error('write failed')
  })
  await expect(createBotGroupThread(groups, group.id, archive)).rejects.toThrow('write failed')
  expect(store.listing()[0].latest?.text).toBe('Check')
  expect(store.get(group.id)).toEqual(group)
  expect(store.roomMessages(group.id, undefined).map((post) => post.id)).toEqual([old.id])
  expect(close).toHaveBeenCalledWith(groups, [{ botId: 'scout', sessionId: 'new-session' }])
})
