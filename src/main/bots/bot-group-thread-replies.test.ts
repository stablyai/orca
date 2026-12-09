import { expect, it, onTestFinished, vi } from 'vitest'
import { botGroupRoom, type BotGroup } from '../../shared/bots/bot-group'
import { botGroupAudience } from '../../shared/bots/bot-group-mentions'
import SyncDatabase from '../sqlite/sync-database'
import { createBotGroupThread, removeBotFromGroups, updateBotGroup } from './bot-group-membership'
import { setBotGroupReplies } from './bot-group-replies'
import type { BotGroupRuntime } from './bot-group-runtime'
import { BotGroupStore } from './bot-group-store'

// Session creation/closing and journal reads are the native-agent boundary. The group mutations,
// queue, SQLite record, schema readback and audience calculation below are the production paths.
vi.mock('./bot-chat-session', async (load) => ({
  ...(await load<Record<string, unknown>>()),
  startBotSession: async (_runtime: unknown, _bot: unknown, options: { sessionId: string }) =>
    options.sessionId,
  requireStructuredHost: async () => ({
    journalReads: () => ({
      operationWindow: async () => ({ snapshot: { items: [], submissions: [] } })
    })
  })
}))
vi.mock('./bot-mail-chat', async (load) => ({
  ...(await load<Record<string, unknown>>()),
  closeMemberChat: async () => {}
}))

const bots = [
  { id: 'atlas', name: 'Atlas', hostId: 'local', agent: 'claude' },
  { id: 'sage', name: 'Sage', hostId: 'local', agent: 'claude' }
]

function rooms() {
  const db = new SyncDatabase(':memory:')
  onTestFinished(() => db.close())
  const store = new BotGroupStore(db)
  const members = (room: string) =>
    bots.map(({ id }) => ({ botId: id, sessionId: `bot-group-member-${room}-${id}` }))
  const group: BotGroup = {
    id: 'release',
    name: 'Release',
    hostId: 'local',
    revision: 1,
    folder: '/work/release',
    folderWorkspaceId: 'release-home',
    createdAt: 1,
    members: members('main'),
    replyMode: { kind: 'all' },
    // Legacy records have no thread override; their existing audience must survive a main edit.
    threads: ['plan', 'review'].map((id) => ({ id, createdAt: 1, members: members(id) }))
  }
  store.put(group)
  const runtime = {
    bots: { assertEnabled: () => {}, list: () => bots }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these mutations use the real store/queue and only the roster port; native sessions are bounded above.
  const groups = {
    store,
    runtime,
    queues: new Map(),
    changed: vi.fn()
  } as unknown as BotGroupRuntime
  const audience = (threadId?: string) =>
    botGroupAudience('Please review the release.', store.room(group.id, threadId), bots)
  return { db, store, group, groups, audience }
}

it('persists independent thread audiences through the real store and room lookup', async () => {
  const { db, store, group, groups, audience } = rooms()
  await setBotGroupReplies(groups, {
    groupId: group.id,
    threadId: 'plan',
    revision: 1,
    replyMode: { kind: 'mentions' }
  })
  await setBotGroupReplies(groups, {
    groupId: group.id,
    threadId: 'review',
    revision: 2,
    replyMode: { kind: 'bot', botId: 'sage' }
  })
  expect([audience(), audience('plan'), audience('review')]).toEqual([
    ['atlas', 'sage'],
    [],
    ['sage']
  ])
  const reopened = new BotGroupStore(db)
  expect(reopened.get(group.id)).toEqual(store.get(group.id))
  expect(reopened.memberOf('bot-group-member-plan-atlas')?.group.replyMode).toEqual({
    kind: 'mentions'
  })
  expect(botGroupAudience('@Atlas check this.', reopened.room(group.id, 'plan'), bots)).toEqual([
    'atlas'
  ])
})

it('keeps older threads on their old audience when either main-room edit changes its default', async () => {
  const { store, group, groups, audience } = rooms()
  await updateBotGroup(groups, {
    groupId: group.id,
    revision: 1,
    replyMode: { kind: 'mentions' }
  })
  expect([audience(), audience('plan'), audience('review')]).toEqual([
    [],
    ['atlas', 'sage'],
    ['atlas', 'sage']
  ])
  const { threadId } = await createBotGroupThread(groups, group.id)
  expect(audience(threadId)).toEqual([])
  await setBotGroupReplies(groups, {
    groupId: group.id,
    revision: store.get(group.id).revision,
    replyMode: { kind: 'bot', botId: 'atlas' }
  })
  expect([audience(), audience('plan'), audience(threadId)]).toEqual([
    ['atlas'],
    ['atlas', 'sage'],
    []
  ])
})

it('normalizes only a removed default replier while retaining other rooms and their sessions', async () => {
  const { store, group, groups, audience } = rooms()
  await setBotGroupReplies(groups, {
    groupId: group.id,
    threadId: 'plan',
    revision: 1,
    replyMode: { kind: 'bot', botId: 'sage' }
  })
  await setBotGroupReplies(groups, {
    groupId: group.id,
    threadId: 'review',
    revision: 2,
    replyMode: { kind: 'bot', botId: 'atlas' }
  })
  await removeBotFromGroups(groups, 'sage')
  expect([audience(), audience('plan'), audience('review')]).toEqual([['atlas'], [], ['atlas']])
  expect(store.room(group.id, 'plan').replyMode).toEqual({ kind: 'mentions' })
  expect(store.room(group.id, 'review').members).toEqual([
    { botId: 'atlas', sessionId: 'bot-group-member-review-atlas' }
  ])
})

it('refuses a missing room or a default replier that is no longer a member without changing other rooms', async () => {
  const { store, group, groups } = rooms()
  const input = { groupId: group.id, revision: 1, replyMode: { kind: 'mentions' as const } }
  await expect(setBotGroupReplies(groups, { ...input, threadId: 'closed-thread' })).rejects.toThrow(
    'This thread is no longer in the group.'
  )
  await expect(
    setBotGroupReplies(groups, {
      ...input,
      threadId: 'plan',
      replyMode: { kind: 'bot', botId: 'former-member' }
    })
  ).rejects.toMatchObject({ data: { botFailure: { code: 'groupReplierGone' } } })
  expect(store.get(group.id)).toEqual(group)
  expect(groups.changed).not.toHaveBeenCalled()
})

it('serializes two editors of the same revision and rejects the stale edit without overwriting', async () => {
  const { store, group, groups, audience } = rooms()
  const results = await Promise.allSettled(
    ['plan', 'review'].map((threadId) =>
      setBotGroupReplies(groups, {
        groupId: group.id,
        threadId,
        revision: 1,
        replyMode: { kind: 'mentions' }
      })
    )
  )
  expect(results.map(({ status }) => status)).toEqual(['fulfilled', 'rejected'])
  expect(results[1]).toMatchObject({
    reason: { data: { botFailure: { code: 'groupChanged' } } }
  })
  expect(store.get(group.id).revision).toBe(2)
  expect([audience('plan'), audience('review')]).toEqual([[], ['atlas', 'sage']])
  expect(botGroupRoom(store.get(group.id), undefined).replyMode).toEqual({ kind: 'all' })
})
