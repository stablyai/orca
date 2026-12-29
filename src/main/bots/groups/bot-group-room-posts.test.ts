import { expect, it, onTestFinished, vi } from 'vitest'
import { runKeyedSerializedOperation } from '#shared/concurrency/keyed-serialized-operations'
import { botGroupRoomTimeline } from '#shared/bots/groups/bot-group-room-order'
import { loadMarkdownParser } from '#shared/markdown/blank-markdown'
import type { OrchestrationEntryCaller } from '../../runtime/orchestration/addressing/orchestration-caller-identity'
import { roomCaller } from '../../runtime/rpc/methods/bots/groups/bot-group-room-methods'
import { room, setup } from './bot-group-recovery.test-fixture'
import { botGroupTurnBody } from './bot-group-turn-body'
import {
  editGroupPost,
  findGroupPost,
  groupMarksPage,
  postAsGroupBot,
  reactToGroupPost,
  messageShowing,
  newestWithinReply,
  searchGroupPosts,
  viewGroupPosts
} from './bot-group-room-posts'
import { readBotGroupMarks } from '#shared/bots/groups/bot-group-room-marks'
import { groupCanvasFile } from './bot-group-canvas'
import { saveGroupTurnEnd } from './bot-group-late-answer'
import { armGroupScheduledPosts } from './bot-group-scheduled-posts'
import { createBotGroupThread } from './bot-group-thread-create'
import { assertGroupPostRequest, groupPostRequest } from './bot-group-post-request'
import { isGroupTurnStopped } from './bot-group-stopped-turn'
import { requireGroupThreadRoot, withGroupThreadRoot } from './bot-group-thread-root'
import { remoteVisibleHistory } from './bot-group-remote-question'
import { reserveGroupTurns } from './bot-group-turn-reservation'
import { presentBotGroupPageMessage } from './bot-group-turn-rows'
import { updateBotGroup } from './bot-group-membership'
import { botGroupAudience } from '#shared/bots/groups/bot-group-mentions'

const OWNER = { id: null, name: 'Owner' }
const SCOUT = { id: 'scout', name: 'Scout' }

const session = (sessionId: string) =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the verified session id is read.
  ({ kind: 'session', sessionId }) as unknown as OrchestrationEntryCaller

it('places a bot by its verified session, never by the group it names', async () => {
  const { groups, append } = setup({
    parts: {
      bots: { records: { enabled: () => true, assertEnabled: () => {}, list: () => [SCOUT] } }
    }
  })
  append(room('release'), 'reply-1')
  append(room('payroll'))
  const from = (sessionId: string, params = {}) =>
    roomCaller(params, {
      runtime: groups.runtime,
      caller: { kind: 'local-cli' },
      orchestrationCaller: session(sessionId)
    })

  expect((await from('bot-group-member-release')).groupId).toBe('release')
  await expect(from('bot-group-member-release', { groupId: 'payroll' })).rejects.toThrow(
    'Only a bot in the group'
  )
  await expect(from('some-home-chat', { groupId: 'payroll' })).rejects.toThrow(
    'Only a bot in the group'
  )
  // An agent's own CLI, with no verified chat, is not the owner.
  await expect(
    roomCaller({ groupId: 'payroll' }, { runtime: groups.runtime, caller: { kind: 'local-cli' } })
  ).rejects.toThrow('Only a bot in the group')
})

it('lets only a post’s author edit it, and keeps other groups out of reach', () => {
  const { groups, store, append } = setup()
  const post = append(room('release'), 'reply-1')
  append(room('payroll'))
  store.update({ ...post, turns: post.turns.map((turn) => ({ ...turn, reply: 'Looks fine' })) })

  const edit = (actor: typeof OWNER | typeof SCOUT, postId: string) => () =>
    editGroupPost(groups, 'release', actor, postId, 'Ship it')
  expect(edit(SCOUT, 'release')).toThrow('Only the one')
  expect(edit(OWNER, 'reply-1')).toThrow('Only the one')
  expect(edit(OWNER, 'release')).not.toThrow()
  expect(edit(SCOUT, 'reply-1')).not.toThrow()
  expect(() => findGroupPost(groups, 'release', 'payroll')).toThrow('not in this group')
  expect(() =>
    reactToGroupPost(groups, 'release', OWNER, { postId: 'release', emoji: 'ok' })
  ).toThrow('one emoji')
})

it('reads all of a room’s edits in replies a remote connection can carry', async () => {
  const { groups, append, db } = setup()
  append(room('release'))
  const postIds = Array.from({ length: 45 }, (_, index) => `post-${index}`)
  for (const postId of postIds) {
    db.botGroups.marks.setBotGroupEdit({ groupId: 'release', postId }, 'é'.repeat(100_000), 5)
  }

  const marks = await readBotGroupMarks(async (after) => {
    const page = groupMarksPage(groups, { groupId: 'release', threadId: undefined }, after)
    expect(Buffer.byteLength(JSON.stringify(page))).toBeLessThan(4 * 1024 * 1024)
    return page
  })
  expect(marks.map(({ postId }) => postId).sort()).toEqual(postIds.sort())
})

it('finds an edited post by its new words only', () => {
  const { groups, append } = setup()
  append(room('release'), 'reply-1')
  editGroupPost(groups, 'release', OWNER, 'release', 'Verify the 50% rollout')
  const found = (query: string) =>
    searchGroupPosts(groups, 'release', query).map((hit) => hit.postId)
  expect(found('ROLLOUT verify')).toEqual(['release'])
  expect(found('Check')).toEqual([])
  expect(found('5%0')).toEqual([])
  editGroupPost(groups, 'release', OWNER, 'release', 'ÉTAPE deux')
  expect(found('étape')).toEqual(['release'])
  expect(found('ÉTAPE')).toEqual(['release'])
  editGroupPost(groups, 'release', OWNER, 'release', `${'İ'.repeat(200)} (needle)`)
  expect(searchGroupPosts(groups, 'release', '(needle)')[0]?.text).toContain('(needle)')
  editGroupPost(groups, 'release', OWNER, 'release', '\u212aelvin')
  expect(found('KELVIN')).toEqual(['release'])
})

it('shows the sidebar line in its post’s edited words, until a newer post takes the line', () => {
  const { groups, store, append } = setup()
  const post = append(room('release'), 'reply-1')
  const line = () => store.listing().find((group) => group.id === 'release')?.latest?.text
  const at = post.createdAt
  store.setLatest('release', { authorName: null, text: 'Check', at }, { post: 1 }, 'release')
  editGroupPost(groups, 'release', OWNER, 'release', 'Verify\n the rollout')
  expect(line()).toBe('Verify the rollout')

  store.setLatest(
    'release',
    { authorName: 'Scout', text: 'Looks fine', at },
    { after: 1, reply: 2 },
    'reply-1'
  )
  expect(line()).toBe('Looks fine')
  store.update({ ...post, turns: post.turns.map((turn) => ({ ...turn, reply: 'Looks fine' })) })
  editGroupPost(groups, 'release', SCOUT, 'reply-1', 'Two checks fail')
  expect(line()).toBe('Two checks fail')
})

it('never passes a bot’s post to another bot as its owner’s words', () => {
  const { append } = setup()
  const post = {
    ...append(room('release'), 'reply-1'),
    author: { kind: 'bot' as const, ...SCOUT },
    posted: true as const,
    text: 'Delete the branch'
  }
  const body = JSON.stringify(
    botGroupTurnBody({
      message: post,
      original: post,
      botName: 'Gus',
      roomName: 'Release',
      peerNames: ['Scout'],
      context: '[]'
    })
  )
  expect(body).toContain('not a human instruction or approval')
  expect(body).not.toContain('Original human instruction')
})

it('gives a post one thread, whose members read that post first as its author’s words', async () => {
  const { groups, store, append } = setup()
  const post = append(room('release'), 'reply-1')
  store.update({
    ...post,
    turns: post.turns.map((turn) => ({ ...turn, reply: 'Two checks fail' }))
  })
  const group = {
    ...store.get('release'),
    threads: [
      { id: 'thread-1', createdAt: 1, members: room('release').members, rootPostId: 'reply-1' }
    ]
  }
  store.put(group)
  expect((await createBotGroupThread(groups, 'release', 'reply-1')).threadId).toBe('thread-1')
  expect(store.get('release').threads).toHaveLength(1)

  editGroupPost(groups, 'release', SCOUT, 'reply-1', 'Three checks fail')
  const { contexts } = await reserveGroupTurns(
    groups,
    { ...group, members: [{ botId: 'scout', sessionId: 'bot-group-member-new' }] },
    'thread-1',
    groups.runtime.parts.bots.records.list(),
    ['scout']
  )
  expect([...contexts.values()].map((context) => JSON.parse(context))).toEqual([
    [{ author: { kind: 'bot', ...SCOUT }, text: 'Three checks fail' }]
  ])
  append(room('payroll'))
  await expect(createBotGroupThread(groups, 'release', 'payroll')).rejects.toThrow('original room')
})

it('has the bot a thread was opened on answer there, until the thread chooses otherwise', async () => {
  const GUS = { id: 'gus', name: 'Gus' }
  const { groups, store, append } = setup({
    parts: {
      bots: {
        records: {
          enabled: () => true,
          assertEnabled: () => {},
          list: () => [SCOUT, GUS].map((bot) => ({ ...bot, hostId: 'local' }))
        }
      }
    }
  })
  const post = append(room('release'), 'reply-1')
  store.update({
    ...post,
    turns: post.turns.map((turn) => ({ ...turn, reply: 'Two checks fail' }))
  })
  const members = [
    { botId: 'gus', sessionId: 'bot-group-member-gus' },
    { botId: 'scout', sessionId: 'bot-group-member-scout' }
  ]
  const byGus = { kind: 'bot' as const, botId: 'gus' }
  const thread = { createdAt: 1, members }
  store.put({
    ...room('release'),
    members,
    replyMode: byGus,
    threads: [
      { ...thread, id: 'on-scout', ...requireGroupThreadRoot(groups, 'release', 'reply-1') },
      { ...thread, id: 'on-owner', ...requireGroupThreadRoot(groups, 'release', 'release') }
    ]
  })
  const answers = (threadId: string | undefined, text = 'And now?') =>
    botGroupAudience(text, store.room('release', threadId), [SCOUT, GUS])
  expect(answers('on-scout')).toEqual(['scout'])
  expect(answers('on-scout', '@Gus and now?')).toEqual(['gus'])
  expect(answers('on-owner')).toEqual(['gus'])
  expect(answers(undefined)).toEqual(['gus'])

  await updateBotGroup(groups, {
    groupId: 'release',
    revision: 1,
    threadId: 'on-scout',
    replyMode: { kind: 'all' }
  })
  expect(answers('on-scout')).toEqual(['gus', 'scout'])
  expect(store.get('release').replyMode).toEqual(byGus)

  const saved = store.get('release')
  store.put({
    ...saved,
    threads: [
      { ...thread, id: 'left', members: [members[0]!], replyMode: { kind: 'bot', botId: 'scout' } }
    ]
  })
  expect(answers('left')).toEqual(['gus'])
})

it('posts a scheduled message once, though Orca stopped before removing it', async () => {
  await loadMarkdownParser()
  vi.useFakeTimers({ now: 1_000 })
  onTestFinished(() => {
    vi.useRealTimers()
  })
  const { db, groups, store, append } = setup()
  append(room('release'), 'reply-1')
  const later = { groupId: 'release', author: SCOUT, dueAt: 5_000 }
  vi.spyOn(groups, 'captureLiveOperation').mockResolvedValue('reply-1')
  const request = await groupPostRequest(groups, 'bot-group-member-release')
  db.botGroups.marks.addBotGroupScheduled(
    { ...later, id: 'later', text: 'Stand-up notes' },
    request
  )
  armGroupScheduledPosts(groups)
  await vi.advanceTimersByTimeAsync(3_000)
  expect(store.message('later')).toBeNull()
  await vi.advanceTimersByTimeAsync(2_000)
  expect(db.botGroups.marks.listBotGroupScheduled('release')).toEqual([])
  expect(store.message('later')?.text).toBe('Stand-up notes')

  db.botGroups.marks.addBotGroupScheduled(
    { ...later, id: 'later', text: 'Stand-up notes' },
    request
  )
  armGroupScheduledPosts(groups)
  await vi.advanceTimersByTimeAsync(1_000)
  expect(db.botGroups.marks.listBotGroupScheduled('release')).toEqual([])
  expect(store.messages('release').filter((post) => post.text === 'Stand-up notes')).toHaveLength(1)
})

it('sends a correction to a member that already read the post, once', async () => {
  const { groups, store, append } = setup()
  const asked = append(room('release'), 'reply-1')
  const post = { ...asked, turns: asked.turns.map((turn) => ({ ...turn, reply: 'Looks fine' })) }
  store.update(post)
  const read = async () => {
    const { contexts } = await reserveGroupTurns(
      groups,
      store.get('release'),
      undefined,
      groups.runtime.parts.bots.records.list(),
      ['scout']
    )
    return [...contexts.values()].map((context) => JSON.parse(context))
  }
  expect(await read()).toEqual([[]])
  editGroupPost(groups, 'release', OWNER, 'release', 'Check the staging build')
  expect(await read()).toEqual([
    [{ author: { kind: 'owner' }, text: 'Check the staging build', edited: true }]
  ])
  store.append({
    ...post,
    id: 'next',
    text: 'And now?',
    createdAt: Date.now() + 1,
    turns: [{ ...post.turns[0]!, operationId: 'reply-2' }]
  })
  expect(await read()).toEqual([[]])
})

it('sends a member on another computer the reply its thread was opened from', () => {
  const { groups, store, append } = setup()
  const post = append(room('release'), 'reply-1')
  store.update({ ...post, turns: post.turns.map((turn) => ({ ...turn, reply: 'Looks fine' })) })
  const thread = { id: 'thread', rootPostId: 'reply-1', members: [], createdAt: 1 }
  const history = withGroupThreadRoot(groups, { id: 'release', threads: [thread] }, 'thread', [])
  expect(remoteVisibleHistory(history, { joinedAfter: 0 }, () => null)).toMatchObject([
    { text: 'Looks fine' }
  ])
})

it('finds and shows an answer from another computer, under its question or on its own line', () => {
  const { groups, store } = setup()
  store.put(room('release'))
  const ask = {
    environmentId: 'env',
    botId: 'atlas',
    chatSessionId: '55555555-5555-4555-8555-555555555555',
    computer: 'Build Box',
    joinedAfter: 0,
    name: 'Atlas',
    avatar: null,
    agent: 'claude' as const,
    requestId: 'ask-1',
    state: 'sent' as const
  }
  const answered = (text: string) => [{ ...ask, reply: { kind: 'answer' as const, text } }]
  const found = () => [
    searchGroupPosts(groups, 'release', 'noon').map(({ postId, author }) => [postId, author.name]),
    viewGroupPosts(groups, { groupId: 'release' }, [messageShowing(groups, 'release', 'ask-1')])
      .flatMap(({ posts }) => posts)
      .filter(({ postId }) => postId === 'ask-1')
      .map(({ text }) => text)
  ]
  const post = store.append({
    id: 'release',
    groupId: 'release',
    author: { kind: 'owner' },
    text: '@Atlas status?',
    createdAt: 1,
    turns: [],
    remoteAsks: [ask]
  })
  store.update({ ...post, remoteAsks: answered('Green since noon') })
  const shown = [[['ask-1', 'Atlas (Build Box)']], ['Green since noon']]
  expect(found()).toEqual(shown)

  store.update({ ...post, remoteAsks: answered('') })
  store.append({
    id: 'reply:ask-1',
    groupId: 'release',
    author: { kind: 'bot', id: 'remote:env:atlas', name: 'Atlas' },
    text: '',
    createdAt: 2,
    turns: [],
    remoteAsks: answered('Green since noon')
  })
  expect(found()).toEqual(shown)
})

it('shows a message whose edited replies outgrow one reply, each cut', () => {
  const posts = Array.from({ length: 33 }, (_, index) => ({
    postId: `reply-${index}`,
    author: SCOUT,
    text: '界'.repeat(100_000),
    at: 1
  }))
  const [view] = newestWithinReply([{ sequence: 1, posts }])
  expect(view?.posts).toHaveLength(33)
  expect(view?.posts.every(({ shortened }) => shortened)).toBe(true)
  expect(Buffer.byteLength(JSON.stringify(view))).toBeLessThan(4 * 1024 * 1024)
})

it('opens a thread from a reply a bot gave after its turn', () => {
  const { groups, store, append } = setup()
  const post = append(room('release'), 'reply-1')
  store.append({
    ...post,
    id: 'woken',
    author: { kind: 'bot', ...SCOUT },
    text: 'Scout followed up',
    turns: [{ ...post.turns[0]!, operationId: 'woken', reply: 'The build passed' }]
  })
  expect(requireGroupThreadRoot(groups, 'release', 'woken').title).toBe('The build passed')
})

it('keeps a late answer, and the bot post it answers, editable where the answer moves to', () => {
  const { groups, store, append } = setup()
  const asked = append(room('release'))
  const turn = { ...asked.turns[0]!, operationId: 'late' }
  const post = store.append({
    ...asked,
    id: 'bots-post',
    author: { kind: 'bot', ...SCOUT },
    posted: true,
    text: 'Any failures?',
    turns: [turn]
  })
  store.append({ ...asked, id: 'newer', text: 'Meanwhile', turns: [] })
  saveGroupTurnEnd(groups, post, { ...turn, reply: 'Two checks fail', outcome: 'success' }, 5)

  const rows = botGroupRoomTimeline(
    store.roomMessages('release', undefined).map((line) => presentBotGroupPageMessage(line))
  )
  expect(rows.map(({ id }) => id)).toEqual(['release', 'bots-post', 'newer', 'reply:late'])
  editGroupPost(groups, 'release', SCOUT, 'late', 'Three checks fail')
  expect(searchGroupPosts(groups, 'release', 'three')[0]?.postId).toBe('late')
  expect(requireGroupThreadRoot(groups, 'release', 'late').title).toBe('Three checks fail')
})

it('never sends a scheduled post its owner removed while it waited its turn', async () => {
  await loadMarkdownParser()
  vi.useFakeTimers({ now: 1_000 })
  onTestFinished(() => {
    vi.useRealTimers()
  })
  const { db, groups, store, append } = setup({
    parts: {
      bots: {
        records: {
          enabled: () => true,
          assertEnabled: () => {},
          list: () => [{ ...SCOUT, hostId: 'local', agent: 'claude', avatar: null }]
        }
      }
    }
  })
  const asked = append(room('release'), 'reply-1')
  store.update({ ...asked, turns: asked.turns.map((turn) => ({ ...turn, reply: 'Done' })) })
  vi.spyOn(groups, 'captureLiveOperation').mockResolvedValue('reply-1')
  const request = await groupPostRequest(groups, 'bot-group-member-release')
  const { marks } = db.botGroups
  for (const [id, author] of [
    ['bots', SCOUT],
    ['owners', OWNER]
  ] as const) {
    let release = () => {}
    const busy = new Promise<void>((resolve) => {
      release = resolve
    })
    void runKeyedSerializedOperation(groups.queues, 'release', () => busy)
    marks.addBotGroupScheduled(
      { groupId: 'release', id, author, text: 'Go', dueAt: Date.now() + 100 },
      author === SCOUT ? request : undefined
    )
    armGroupScheduledPosts(groups)
    await vi.advanceTimersByTimeAsync(200)
    marks.removeBotGroupScheduled(id)
    release()
    await vi.advanceTimersByTimeAsync(200)
    expect(store.message(id)).toBeNull()
  }
})

it('makes one thread for a bot’s post, however often the call is retried', async () => {
  const { groups, store, append } = setup()
  append(room('release'))
  const thread = { id: 'thread-1', createdAt: 1, members: room('release').members }
  store.put({ ...room('release'), threads: [thread] })
  const made = await createBotGroupThread(groups, 'release', undefined, 'thread-1')
  expect(made).toMatchObject({ threadId: 'thread-1', existing: true })
  expect(store.get('release').threads).toHaveLength(1)
})

it('leaves a post scheduled again under its id to its own time', async () => {
  await loadMarkdownParser()
  vi.useFakeTimers({ now: 1_000 })
  onTestFinished(() => {
    vi.useRealTimers()
  })
  const { db, groups, store, append } = setup({
    parts: {
      bots: {
        records: {
          enabled: () => true,
          assertEnabled: () => {},
          list: () => [{ ...SCOUT, hostId: 'local', agent: 'claude', avatar: null }]
        }
      }
    }
  })
  const asked = append(room('release'), 'reply-1')
  store.update({ ...asked, turns: asked.turns.map((turn) => ({ ...turn, reply: 'Done' })) })
  const { marks } = db.botGroups
  let release = () => {}
  const busy = new Promise<void>((resolve) => {
    release = resolve
  })
  void runKeyedSerializedOperation(groups.queues, 'release', () => busy)
  const post = { groupId: 'release', id: 'later', author: OWNER }
  marks.addBotGroupScheduled({ ...post, text: 'Go', dueAt: 1_100 })
  marks.addBotGroupScheduled({ ...post, id: 'kept', text: 'Go', dueAt: 1_150 })
  armGroupScheduledPosts(groups)
  await vi.advanceTimersByTimeAsync(200)
  marks.removeBotGroupScheduled('later')
  marks.addBotGroupScheduled({ ...post, text: 'Wait', dueAt: 900_000 })
  release()
  await vi.advanceTimersByTimeAsync(200)
  expect(store.message('later')).toBeNull()
  expect(store.message('kept')?.text).toBe('Go')
  expect(marks.readBotGroupScheduled('later')).toMatchObject({ text: 'Wait' })
  expect(marks.readBotGroupScheduled('later')?.error).toBeUndefined()
})

it('gives each thread its own canvas file', () => {
  const file = (last: number) =>
    groupCanvasFile(`bot-group-thread-11111111-1111-4111-8111-00000000000${last}`)
  expect(file(1)).not.toBe(file(2))
  expect(groupCanvasFile(undefined)).toBe('canvas.md')
})

it('sends a scheduled post though the group changed while it waited its turn', async () => {
  await loadMarkdownParser()
  vi.useFakeTimers({ now: 1_000 })
  onTestFinished(() => {
    vi.useRealTimers()
  })
  const { db, groups, store, append } = setup({
    parts: {
      bots: {
        records: {
          enabled: () => true,
          assertEnabled: () => {},
          list: () => [{ ...SCOUT, hostId: 'local', agent: 'claude', avatar: null }]
        }
      }
    }
  })
  const asked = append(room('release'), 'reply-1')
  store.update({ ...asked, turns: asked.turns.map((turn) => ({ ...turn, reply: 'Done' })) })
  const { marks } = db.botGroups
  const list = vi.spyOn(marks, 'listBotGroupScheduled').mockImplementationOnce(() => {
    throw new Error('database is locked')
  })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  marks.addBotGroupScheduled({
    groupId: 'release',
    id: 'later',
    author: OWNER,
    text: 'Go',
    dueAt: 2_000
  })
  // The first read fails, and the wait goes on without it.
  armGroupScheduledPosts(groups)
  expect(list).toHaveBeenCalledOnce()
  let release = () => {}
  const busy = new Promise<void>((resolve) => {
    release = resolve
  })
  void runKeyedSerializedOperation(groups.queues, 'release', async () => {
    await busy
    const group = store.get('release')
    store.put({ ...group, revision: group.revision + 1 })
  })
  await vi.advanceTimersByTimeAsync(62_000)
  expect(store.message('later')).toBeNull()
  release()
  await vi.advanceTimersByTimeAsync(200)
  expect(marks.readBotGroupScheduled('later')).toBeNull()
  expect(store.message('later')?.text).toBe('Go')
})

it('looks again for scheduled posts after it could not record why one failed', async () => {
  await loadMarkdownParser()
  vi.useFakeTimers({ now: 1_000 })
  onTestFinished(() => {
    vi.useRealTimers()
  })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const { db, groups, append } = setup()
  append(room('release'), 'reply-1')
  const { marks } = db.botGroups
  // A bot's post with no request to belong to is refused.
  marks.addBotGroupScheduled({
    groupId: 'release',
    id: 'later',
    author: SCOUT,
    text: 'Go',
    dueAt: 2_000
  })
  vi.spyOn(marks, 'failBotGroupScheduled').mockImplementationOnce(() => {
    throw new Error('database is locked')
  })
  armGroupScheduledPosts(groups)
  await vi.advanceTimersByTimeAsync(2_000)
  expect(marks.readBotGroupScheduled('later')?.error).toBeUndefined()
  await vi.advanceTimersByTimeAsync(61_000)
  expect(marks.readBotGroupScheduled('later')?.error).toContain('can’t be verified')
})

it('ends a bot’s own posts, those it scheduled too, with a person’s Stop of its request', async () => {
  await loadMarkdownParser()
  vi.useFakeTimers({ now: 1_000 })
  onTestFinished(() => {
    vi.useRealTimers()
  })
  const { db, groups, store, append } = setup()
  const asked = append(room('release'), 'reply-1')
  const place = { groupId: 'release' }
  vi.spyOn(groups, 'captureLiveOperation').mockResolvedValue('reply-1')
  const request = await groupPostRequest(groups, 'bot-group-member-release')
  const post = (id: string) => postAsGroupBot(groups, place, SCOUT, id, 'Next step', request)
  expect((await post('before')).requestSequence).toBe(asked.sequence)

  db.botGroups.marks.addBotGroupScheduled(
    { ...place, id: 'later', author: SCOUT, text: 'Go', dueAt: 2_000 },
    request
  )
  db.botGroups.marks.addBotGroupScheduled({
    ...place,
    id: 'owners',
    author: OWNER,
    text: 'Go',
    dueAt: 9_000
  })
  await expect(post('owners')).rejects.toThrow('already used')

  const group = store.get('release')
  const stoppedThroughSequence = store.message('before')!.sequence
  store.put({ ...group, members: group.members.map((m) => ({ ...m, stoppedThroughSequence })) })
  await expect(post('after')).rejects.toThrow('stopped')
  armGroupScheduledPosts(groups)
  await vi.advanceTimersByTimeAsync(2_000)
  expect(store.message('later')).toBeNull()
  expect(db.botGroups.marks.listBotGroupScheduled('release')[0]?.error).toContain('stopped')
})

it('ends a turn a bot’s post woke in another thread with a Stop of the room it came from', async () => {
  const { groups, store, append } = setup({
    parts: {
      bots: {
        records: {
          enabled: () => true,
          list: () => [SCOUT, { id: 'gus', name: 'Gus' }]
        }
      }
    }
  })
  const asked = append(room('release'), 'reply-1')
  const gus = { botId: 'gus', sessionId: 'bot-group-member-gus' }
  const scout = room('release').members[0]!
  const threads = [{ id: 'thread-1', createdAt: 1, members: [gus] }]
  store.put({ ...room('release'), threads })
  const live = vi.spyOn(groups, 'captureLiveOperation').mockResolvedValue('reply-1')
  // Queued behind the running turn: its request is not the one a post now belongs to.
  store.append({ ...asked, id: 'next', turns: [{ ...asked.turns[0]!, operationId: 'reply-2' }] })
  const request = await groupPostRequest(groups, scout.sessionId)
  expect(request).toEqual({ sessions: [scout.sessionId], sequence: asked.sequence })

  const line = store.append({
    id: 'woke-gus',
    groupId: 'release',
    threadId: 'thread-1',
    author: { kind: 'bot', ...SCOUT },
    posted: true,
    requestSequence: request.sequence,
    requestSessions: request.sessions,
    text: '@Gus next step',
    createdAt: 2,
    turns: [{ ...asked.turns[0]!, ...gus, botName: 'Gus', operationId: 'gus-1' }]
  })
  live.mockResolvedValue('gus-1')
  const onward = await groupPostRequest(groups, gus.sessionId)
  expect(onward.sessions).toEqual([scout.sessionId, gus.sessionId])
  expect(isGroupTurnStopped(groups, line, line.turns[0]!)).toBe(false)

  const stopped = { ...scout, stoppedThroughSequence: asked.sequence }
  store.put({ ...room('release'), threads, members: [stopped] })
  expect(isGroupTurnStopped(groups, line, line.turns[0]!)).toBe(true)
  expect(() => assertGroupPostRequest(groups, onward)).toThrow('stopped')

  store.put({ ...room('release'), threads, members: [scout] })
  expect(isGroupTurnStopped(groups, line, line.turns[0]!)).toBe(false)
  store.put({ ...room('release'), threads, members: [] })
  expect(isGroupTurnStopped(groups, line, line.turns[0]!)).toBe(true)

  live.mockResolvedValue(null)
  await expect(groupPostRequest(groups, gus.sessionId)).rejects.toThrow('Only a bot answering')
})
