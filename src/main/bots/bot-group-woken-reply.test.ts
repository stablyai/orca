// A member's turn that no message opened (a background task's end woke it) posts its reply to the
// room once, as a new line under the request its last room turn served.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import type {
  AgentJournalItemBody,
  AgentJournalSubmission
} from '../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalTurnLifecycleState } from '../../shared/agent-session/journal/agent-journal-turn-lifecycle'
import { botGroupContext, type BotGroup, type BotGroupMessage } from '../../shared/bots/bot-group'
import { botGroupRoomOrder } from '../../shared/bots/bot-group-room-order'
import { agentJournalSubmissionKey } from '../../shared/agent-session/journal/agent-session-journal-item-key'
import { botGroupTurnChain } from '../../shared/bots/groups/bot-group-turn-chain.test-fixture'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { clearHostQuitPending, markHostQuitPending } from '../startup/quit/host-shutdown-state'
import { completedGroupReplies } from './bot-group-completed-replies'
import { noteBotGroupMemberReply, resumeBotGroupReplies } from './bot-group-latest'
import { removeBotFromGroups } from './bot-group-membership'
import { runtimeBotGroups } from './bot-group-runtime'
import { presentBotGroupPageMessage, readBotGroupTurnRows } from './bot-group-turn-rows'
import { wokenGroupReplyLineId } from './bot-group-woken-reply'
import { journalSubmission, ORCA_SEND } from './bot-journal-submission.test-fixture'

const journal = vi.hoisted(() => vi.fn())
const operationSent = vi.hoisted(() => vi.fn(async () => true))
const canonicalItemIds = vi.hoisted(() => vi.fn())
vi.mock('./hosts/bot-structured-host', async (load) => ({
  ...(await load<Record<string, unknown>>()),
  requireStructuredHost: async () => ({
    journalReads: () => ({ operationWindow: journal, operationSent, canonicalItemIds })
  })
}))
vi.mock('./bot-mail-chat', async (load) => ({
  ...(await load<Record<string, unknown>>()),
  closeMemberChat: async () => {}
}))

const SESSION = 'bot-group-member-scout'
const LINE = wokenGroupReplyLineId(SESSION, '1')
const BOTS = [
  { id: 'bot-0', name: 'Scout', avatar: null, agent: 'claude' },
  { id: 'bot-1', name: 'Bob', avatar: null, agent: 'claude' }
]
const say = (text: string): AgentJournalItemBody => ({
  kind: 'message',
  role: 'assistant',
  blocks: [{ type: 'text', text }]
})
const tool: AgentJournalItemBody = {
  kind: 'tool-call',
  name: 'Read',
  input: {},
  state: 'completed'
}

/** The member's chat: turn 0 opened by the room post `original`, then turn 1 opened by `opener`
 *  (none: it woke on its own; `orcaContinue`: Orca's own send) ending in `state` with `steps`, and
 *  any `more` sends. */
function memberChat(
  steps: AgentJournalItemBody[],
  options: {
    opener?: string
    orcaContinue?: boolean
    state?: AgentJournalTurnLifecycleState
    outcome?: 'success' | 'failure'
    more?: AgentJournalSubmission[]
  } = {}
) {
  const chain = botGroupTurnChain(['original', options.opener ?? null])
  const items = chain.items.map((item) =>
    item.itemId === 'turn-1' && item.body.kind === 'turn'
      ? {
          ...item,
          body: {
            ...item.body,
            state: options.state ?? 'completed',
            completedAt: 30,
            ...(options.outcome ? { outcome: options.outcome } : {})
          }
        }
      : item
  )
  for (const body of steps) {
    items.push({
      itemId: `turn-1-step-${items.length}`,
      sequence: items.length + 1,
      revision: 1,
      observedAt: 30,
      turnScope: { kind: 'turn', turnItemId: 'turn-1' },
      body
    })
  }
  const submissions = chain.submissions.map((submission) =>
    options.orcaContinue && submission.clientMessageId === options.opener
      ? { ...submission, ...ORCA_SEND }
      : submission
  )
  return { snapshot: { items, submissions: [...submissions, ...(options.more ?? [])] } }
}

function room(bots = BOTS) {
  const directory = mkdtempSync(join(tmpdir(), 'orca-room-woken-reply-'))
  const path = join(directory, 'orchestration.db')
  let db = new OrchestrationDb(path)
  onTestFinished(() => {
    db.close()
    rmSync(directory, { recursive: true, force: true })
  })
  const runtime: OrcaRuntimeService = Object.assign(Object.create(null), {
    getOrchestrationDb: () => db,
    getExistingOrchestrationDbForReceipts: () => db,
    bots: { assertEnabled: () => {}, enabled: () => true, list: () => bots },
    notifyBotGroupsChanged: () => {}
  })
  const groups = runtimeBotGroups(runtime)
  const { store } = groups
  const groupId = 'room-1'
  const group: BotGroup = {
    id: groupId,
    name: 'Release',
    hostId: 'local',
    revision: 1,
    folder: '/work/release',
    folderWorkspaceId: 'folder:release',
    createdAt: 0,
    members: [
      { botId: 'bot-0', sessionId: SESSION },
      { botId: 'bot-1', sessionId: 'bot-group-member-bob' }
    ],
    replyMode: { kind: 'all' }
  }
  store.put(group)
  const original = store.append({
    id: 'original',
    groupId,
    author: { kind: 'owner' },
    text: 'Start the build and tell me when it is done',
    createdAt: 0,
    turns: [
      {
        operationId: 'original',
        botId: 'bot-0',
        botName: 'Scout',
        avatar: null,
        agent: 'claude',
        sessionId: SESSION
      }
    ]
  })
  const restart = () => {
    db.close()
    db = new OrchestrationDb(path)
    return runtimeBotGroups(groups.runtime)
  }
  const woke = async (chat: ReturnType<typeof memberChat>) => {
    journal.mockReset()
    journal.mockResolvedValue(chat)
    await noteBotGroupMemberReply(groups.runtime, SESSION, '1')
  }
  return { groups, store, group, groupId, original, restart, woke }
}

it('posts a woken turn’s reply as a new line of the bot’s under the request it served', async () => {
  const { store, groupId, woke } = room()
  await woke(memberChat([tool, say('The build finished green.')]))
  expect(store.messages(groupId).map(({ id }) => id)).toEqual(['original', LINE])
  expect(store.message(LINE)).toMatchObject({
    author: { kind: 'bot', id: 'bot-0', name: 'Scout' },
    rootRequestId: 'original',
    rootSequence: store.message('original')!.sequence,
    turns: [{ botId: 'bot-0', sessionId: SESSION, reply: 'The build finished green.' }]
  })
  // The question's own answer is left as it was.
  expect(store.message('original')!.turns[0].reply).toBeUndefined()
})

it('reads the request a woken turn served once more when the first read fails', async () => {
  const { groups, store, groupId } = room()
  const chat = memberChat([say('The build finished green.')])
  journal.mockReset()
  journal
    .mockResolvedValueOnce(chat)
    .mockRejectedValueOnce(new Error('database is locked'))
    .mockResolvedValue(chat)
  await noteBotGroupMemberReply(groups.runtime, SESSION, '1')
  expect(store.messages(groupId).map(({ id }) => id)).toEqual(['original', LINE])
  expect(store.message(LINE)!.turns[0].reply).toBe('The build finished green.')
})

it('gives the line its reply as text, said once in the history other members read', async () => {
  const { groups, store, woke } = room()
  await woke(memberChat([say('The build finished green.')]))
  const line = store.message(LINE)!
  expect(line.text).toBe('The build finished green.')
  const completed = await completedGroupReplies(groups, [line])
  const bob = { botId: 'bot-1', sessionId: 'bot-group-member-bob' }
  expect(JSON.parse(botGroupContext([line], completed, bob))).toEqual([
    { author: { kind: 'bot', id: 'bot-0', name: 'Scout' }, text: 'The build finished green.' }
  ])
})

it('posts the line and its hand-off once, however often the end is read', async () => {
  const { groups, groupId, restart } = room()
  const chat = memberChat([say('@Bob the build is ready for you')])
  journal.mockResolvedValue(chat)
  markHostQuitPending()
  onTestFinished(clearHostQuitPending)
  await noteBotGroupMemberReply(groups.runtime, SESSION, '1')
  const restored = restart()
  clearHostQuitPending()
  await resumeBotGroupReplies(restored, () => true)
  await resumeBotGroupReplies(restored, () => true)
  await noteBotGroupMemberReply(restored.runtime, SESSION, '1')
  await noteBotGroupMemberReply(restored.runtime, SESSION, '1')
  expect(restored.store.messages(groupId).map(({ id }) => id)).toEqual([
    'original',
    LINE,
    `handoff:${LINE}:bot-1`
  ])
  expect(restored.store.message(LINE)!.turns[0].handedOff).toEqual(['bot-1'])
  expect(restored.store.pendingReplyIntents(0)).toEqual([])
  await vi.waitFor(() => expect(restored.deliveries.size).toBe(0))
})

it('keeps the line out of delivery while the room, its history and its sidebar row show it', async () => {
  const { groups, store, groupId, woke, restart } = room()
  await woke(memberChat([say('The build finished green.')]))
  expect(store.pending()).toEqual([])
  expect(groups.deliveries.size).toBe(0)
  const line = store.message(LINE)!
  expect(presentBotGroupPageMessage(line).turns[0].reply).toBe('The build finished green.')
  const rows = await readBotGroupTurnRows(groups, groupId, LINE)
  expect(rows.some((row) => row.body.kind === 'message' && row.body.role === 'assistant')).toBe(
    true
  )
  expect(await completedGroupReplies(groups, [line])).toEqual(
    new Map([[LINE, 'The build finished green.']])
  )
  expect(store.listing()[0].latest).toMatchObject({
    authorName: 'Scout',
    text: 'The build finished green.'
  })
  const restored = restart()
  restored.resumePending(() => true)
  expect(restored.store.pending()).toEqual([])
  expect(restored.deliveries.size).toBe(0)
})

it.each([
  ['a post made after the turn ended', 31, 'Post later'],
  ['a post made as it ended', 30, 'The build finished green.'],
  ['only another bot’s reply', undefined, 'The build finished green.']
])('shows the room’s last line in its sidebar row after %s', async (_, postedAt, shown) => {
  const { groups, store, groupId, original } = room()
  journal.mockReset()
  journal.mockResolvedValue(memberChat([say('The build finished green.')]))
  let place!: () => void
  const placed = new Promise<void>((resolve) => {
    place = resolve
  })
  const noted = noteBotGroupMemberReply(groups.runtime, SESSION, '1', undefined, placed)
  await vi.waitFor(() => expect(store.pendingReplyIntents(0)).toHaveLength(1))
  if (postedAt === undefined) {
    store.setLatest(
      groupId,
      { authorName: 'Bob', text: 'Linter clean.', at: 31 },
      { after: original.sequence, reply: store.reserveReplyOrder() }
    )
  } else {
    store.append(
      {
        id: 'later',
        groupId,
        author: { kind: 'owner' },
        text: 'Post later',
        createdAt: postedAt,
        turns: []
      },
      undefined,
      ({ text }) => text
    )
  }
  place()
  await noted
  expect(store.message(LINE)).not.toBeNull()
  expect(botGroupRoomOrder(store.messages(groupId)).at(-1)!.text).toBe(shown)
  expect(store.listing()[0].latest?.text).toBe(shown)
})

/** Another post of the owner's, stamped on the sidebar row as a send stamps it. */
function laterPost(
  store: ReturnType<typeof room>['store'],
  groupId: string,
  threadId?: string
): BotGroupMessage {
  return store.append(
    {
      id: 'later',
      groupId,
      ...(threadId ? { threadId } : {}),
      author: { kind: 'owner' },
      text: 'Post later',
      createdAt: 31,
      turns: []
    },
    undefined,
    ({ text }) => text
  )
}

it('leaves the sidebar row to a post made after the turn ended, however many lines ago', async () => {
  const { store, groupId, original, woke } = room()
  laterPost(store, groupId)
  for (let index = 0; index < 45; index += 1) {
    store.append({
      id: `report-${index}`,
      groupId,
      rootRequestId: original.id,
      rootSequence: original.sequence,
      author: { kind: 'bot', id: 'bot-1', name: 'Bob' },
      text: `Report ${index}`,
      createdAt: 32,
      turns: []
    })
  }
  await woke(memberChat([say('The build finished green.')]))
  expect(store.message(LINE)).not.toBeNull()
  expect(store.listing()[0].latest?.text).toBe('Post later')
})

it('leaves the sidebar row to a post saved before the end of the turn was noted', async () => {
  const { store, groupId, woke } = room()
  const later = laterPost(store, groupId)
  await woke(memberChat([say('The build finished green.')]))
  expect(botGroupRoomOrder(store.messages(groupId)).map(({ id }) => id)).toEqual([
    'original',
    LINE,
    later.id
  ])
  expect(store.listing()[0].latest?.text).toBe('Post later')
})

it('leaves the sidebar row to a later post in a thread, whose room order stays its own', async () => {
  const { groups, store, group, groupId } = room()
  const threadId = 'bot-group-thread-1'
  store.put({ ...group, threads: [{ id: threadId, createdAt: 1, members: [] }] })
  journal.mockReset()
  journal.mockResolvedValue(memberChat([say('The build finished green.')]))
  let place!: () => void
  const placed = new Promise<void>((resolve) => {
    place = resolve
  })
  const noted = noteBotGroupMemberReply(groups.runtime, SESSION, '1', undefined, placed)
  await vi.waitFor(() => expect(store.pendingReplyIntents(0)).toHaveLength(1))
  laterPost(store, groupId, threadId)
  place()
  await noted
  const reading = (thread?: string) =>
    botGroupRoomOrder(store.roomMessages(groupId, thread)).map(({ id }) => id)
  expect(reading()).toEqual(['original', LINE])
  expect(reading(threadId)).toEqual(['later'])
  expect(store.listing()[0].latest?.text).toBe('Post later')
})

it('keeps a woken line’s rows when its bot leaves the room', async () => {
  const { groups, store, groupId, woke } = room()
  await woke(memberChat([tool, say('The build finished green.')]))
  const rows = await readBotGroupTurnRows(groups, groupId, LINE)
  expect(rows.length).toBeGreaterThan(0)
  await removeBotFromGroups(groups, 'bot-0')
  expect(store.get(groupId).members.map(({ botId }) => botId)).toEqual(['bot-1'])
  expect(store.message(LINE)!.turns[0]).toMatchObject({
    revoked: true,
    reply: 'The build finished green.'
  })
  expect(await readBotGroupTurnRows(groups, groupId, LINE)).toEqual(rows)
  // The member's turn that a post opened freezes from its chat, as before.
  expect(store.message('original')!.turns[0]).toMatchObject({ revoked: true })
  expect(store.message('original')!.turns[0].frozenItems).toBeDefined()
})

it.each([
  ['a turn with no reply text', () => memberChat([say('Checking'), tool])],
  ['a quiet NO_REPLY', () => memberChat([say('NO_REPLY')])],
  ['a failed turn', () => memberChat([say('Partial')], { outcome: 'failure' })],
  ['a cancelled turn', () => memberChat([say('Partial')], { state: 'interrupted' })],
  ['a turn still running', () => memberChat([say('Partial')], { state: 'running' })]
])('posts nothing for %s', async (_, chat) => {
  const { store, groupId, woke } = room()
  await woke(chat())
  expect(store.messages(groupId).map(({ id }) => id)).toEqual(['original'])
})

it('posts nothing once a person stopped the request the member served', async () => {
  const { store, group, groupId, original, woke } = room()
  store.put({
    ...group,
    members: group.members.map((member) =>
      member.sessionId === SESSION
        ? { ...member, stoppedThroughSequence: original.sequence }
        : member
    )
  })
  await woke(memberChat([say('The build finished green.')]))
  expect(store.messages(groupId).map(({ id }) => id)).toEqual(['original'])
})

it('posts nothing for a member moved to a thread since the request it served', async () => {
  const { store, group, groupId, woke } = room()
  store.put({
    ...group,
    members: group.members.filter((member) => member.sessionId !== SESSION),
    threads: [
      { id: 'bot-group-thread-1', createdAt: 1, members: [{ botId: 'bot-0', sessionId: SESSION }] }
    ]
  })
  await woke(memberChat([say('The build finished green.')]))
  expect(store.messages(groupId).map(({ id }) => id)).toEqual(['original'])
})

it('posts nothing for a member that left the room while its end was read', async () => {
  const { store, group, groupId, groups } = room()
  const chat = memberChat([say('The build finished green.')])
  journal.mockReset()
  journal.mockImplementation(async () => {
    store.put({ ...group, members: group.members.filter(({ sessionId }) => sessionId !== SESSION) })
    return chat
  })
  await noteBotGroupMemberReply(groups.runtime, SESSION, '1')
  expect(store.messages(groupId).map(({ id }) => id)).toEqual(['original'])
})

it('posts nothing for a bot that is gone', async () => {
  const { store, groupId, woke } = room([BOTS[1]!])
  await woke(memberChat([say('The build finished green.')]))
  expect(store.messages(groupId).map(({ id }) => id)).toEqual(['original'])
})

/** A room post with a turn for the member, as a person's post (or another author's) reaches it. */
function postFor(
  store: ReturnType<typeof room>['store'],
  groupId: string,
  id: string,
  author: BotGroupMessage['author'] = { kind: 'owner' }
) {
  store.append({
    id,
    groupId,
    author,
    text: `Post ${id}`,
    createdAt: 25,
    followUps: 'steer',
    turns: [
      {
        operationId: id,
        botId: 'bot-0',
        botName: 'Scout',
        avatar: null,
        agent: 'claude',
        sessionId: SESSION
      }
    ]
  })
}

/** `memberChat` whose woken turn 1 had `posts` steered into it after `steps`: each post's prompt
 *  row, then what the turn did after it. */
function steeredChat(
  steps: AgentJournalItemBody[],
  posts: { post: string; after: AgentJournalItemBody[] }[],
  options: Parameters<typeof memberChat>[1] = {}
) {
  const chat = memberChat(steps, {
    ...options,
    more: posts.map(({ post }) =>
      journalSubmission({
        clientMessageId: post,
        answeredInTurn: { turnItemId: 'turn-1', via: 'steer' }
      })
    )
  })
  const items = chat.snapshot.items
  const row = (itemId: string, body: AgentJournalItemBody) =>
    items.push({
      itemId,
      sequence: items.length + 1,
      revision: 1,
      observedAt: 30,
      turnScope: { kind: 'turn', turnItemId: 'turn-1' },
      body
    })
  for (const { post, after } of posts) {
    row(agentJournalSubmissionKey(post), {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text: post }]
    })
    after.forEach((body, at) => row(`turn-1-${post}-${at}`, body))
  }
  return chat
}

it('posts what a woken turn said before a person’s post steered in, and the rest to that post', async () => {
  const { groups, store, groupId, woke } = room()
  postFor(store, groupId, 'steer-post')
  await woke(
    steeredChat([say('Build green.')], [{ post: 'steer-post', after: [say('Linter clean too.')] }])
  )
  expect(store.messages(groupId).map(({ id }) => id)).toEqual(['original', 'steer-post', LINE])
  const line = store.message(LINE)!
  // The line hangs under the request the turn served, not the post that steered in.
  expect(line).toMatchObject({
    rootRequestId: 'original',
    rootSequence: store.message('original')!.sequence,
    text: 'Build green.',
    turns: [{ reply: 'Build green.', continuedBy: 'steer-post' }]
  })
  expect(JSON.stringify(line.turns[0].frozenItems)).not.toContain('Linter clean too.')
  expect(JSON.stringify(line.turns[0].frozenItems)).not.toContain('steer-post')
  expect(store.message('steer-post')!.turns[0].reply).toBe('Linter clean too.')
  const rows = await readBotGroupTurnRows(groups, groupId, 'steer-post')
  expect(rows.some((row) => row.body.kind === 'message' && row.body.role === 'assistant')).toBe(
    true
  )
})

it('gives each person post steered into a woken turn its own stretch', async () => {
  const { store, groupId, woke } = room()
  postFor(store, groupId, 'steer-1')
  postFor(store, groupId, 'steer-2')
  await woke(
    steeredChat(
      [say('Build green.')],
      [
        { post: 'steer-1', after: [say('Linting now.')] },
        { post: 'steer-2', after: [say('Tests pass as well.')] }
      ]
    )
  )
  expect(store.messages(groupId).map(({ id }) => id)).toEqual([
    'original',
    'steer-1',
    'steer-2',
    LINE
  ])
  // The woken line keeps only what came before the first of them.
  expect(store.message(LINE)!.turns[0]).toMatchObject({
    reply: 'Build green.',
    continuedBy: 'steer-1'
  })
  expect(store.message('steer-1')!.turns[0]).toMatchObject({
    reply: 'Linting now.',
    continuedBy: 'steer-2'
  })
  expect(store.message('steer-2')!.turns[0].reply).toBe('Tests pass as well.')
})

it.each([
  // As an opened turn's quiet end, a NO_REPLY one carries no outcome at all.
  ['a quiet NO_REPLY', undefined, [say('NO_REPLY')], ['outcome']],
  ['a failed turn', 'failure' as const, [say('Partial')], []]
])('settles a steered woken turn with %s as an opened one', async (_, outcome, after, absent) => {
  const { store, groupId, woke } = room()
  postFor(store, groupId, 'steer-post')
  await woke(steeredChat([], [{ post: 'steer-post', after }], outcome ? { outcome } : {}))
  expect(store.messages(groupId).map(({ id }) => id)).toEqual(['original', 'steer-post'])
  const turn = store.message('steer-post')!.turns[0]
  expect(turn.reply).toBeNull()
  expect(turn.outcome).toBe(outcome)
  for (const property of absent) {
    expect(turn).not.toHaveProperty(property)
  }
})

it('settles a steered woken turn once, however often its end is read again', async () => {
  const { groups, groupId, restart } = room()
  postFor(groups.store, groupId, 'steer-post')
  const chat = steeredChat([], [{ post: 'steer-post', after: [say('Linter clean.')] }])
  journal.mockReset()
  journal.mockResolvedValue(chat)
  markHostQuitPending()
  onTestFinished(clearHostQuitPending)
  await noteBotGroupMemberReply(groups.runtime, SESSION, '1')
  const restored = restart()
  clearHostQuitPending()
  await resumeBotGroupReplies(restored, () => true)
  await noteBotGroupMemberReply(restored.runtime, SESSION, '1')
  expect(restored.store.messages(groupId).map(({ id }) => id)).toEqual(['original', 'steer-post'])
  expect(restored.store.message('steer-post')!.turns[0].reply).toBe('Linter clean.')
  expect(restored.store.pendingReplyIntents(0)).toEqual([])
})

it('posts a woken turn only another member’s post steered into whole', async () => {
  const { store, groupId, woke } = room()
  postFor(store, groupId, 'bob-post', { kind: 'bot', id: 'bot-1', name: 'Bob' })
  await woke(steeredChat([], [{ post: 'bob-post', after: [say('Done for Bob.')] }]))
  expect(store.messages(groupId).map(({ id }) => id)).toEqual(['original', 'bob-post', LINE])
  const turn = store.message(LINE)!.turns[0]
  expect(turn.reply).toContain('Done for Bob.')
  expect(turn).not.toHaveProperty('continuedBy')
  expect(store.message('bob-post')!.turns[0].reply).toBeUndefined()
})

it('posts a woken turn up to the person’s post when another member’s post also steered in', async () => {
  const { store, groupId, woke } = room()
  postFor(store, groupId, 'bob-post', { kind: 'bot', id: 'bot-1', name: 'Bob' })
  postFor(store, groupId, 'steer-post')
  await woke(
    steeredChat(
      [say('Build green.')],
      [
        { post: 'bob-post', after: [say('Sent Bob the logs.')] },
        { post: 'steer-post', after: [say('Linter clean too.')] }
      ]
    )
  )
  expect(store.messages(groupId).map(({ id }) => id)).toEqual([
    'original',
    'bob-post',
    'steer-post',
    LINE
  ])
  const turn = store.message(LINE)!.turns[0]
  expect(turn.reply).toContain('Sent Bob the logs.')
  expect(turn.reply).not.toContain('Linter clean too.')
  expect(turn.continuedBy).toBe('steer-post')
  expect(store.message('steer-post')!.turns[0].reply).toBe('Linter clean too.')
})

it.each([
  ['no reply text', [say('Checking'), tool]],
  ['a quiet NO_REPLY', [say('NO_REPLY')]]
])('posts no line for a woken turn with %s before a person’s post steered in', async (_, steps) => {
  const { store, groupId, woke } = room()
  postFor(store, groupId, 'steer-post')
  await woke(steeredChat(steps, [{ post: 'steer-post', after: [say('Linter clean.')] }]))
  expect(store.messages(groupId).map(({ id }) => id)).toEqual(['original', 'steer-post'])
  expect(store.message('steer-post')!.turns[0].reply).toBe('Linter clean.')
})

it('posts a steered woken turn’s line once, however often its end is read again', async () => {
  const { groups, groupId, restart } = room()
  postFor(groups.store, groupId, 'steer-post')
  const chat = steeredChat(
    [say('Build green.')],
    [{ post: 'steer-post', after: [say('Linter clean.')] }]
  )
  journal.mockReset()
  journal.mockResolvedValue(chat)
  markHostQuitPending()
  onTestFinished(clearHostQuitPending)
  await noteBotGroupMemberReply(groups.runtime, SESSION, '1')
  const restored = restart()
  clearHostQuitPending()
  await resumeBotGroupReplies(restored, () => true)
  await resumeBotGroupReplies(restored, () => true)
  await noteBotGroupMemberReply(restored.runtime, SESSION, '1')
  await noteBotGroupMemberReply(restored.runtime, SESSION, '1')
  expect(restored.store.messages(groupId).map(({ id }) => id)).toEqual([
    'original',
    'steer-post',
    LINE
  ])
  expect(restored.store.message(LINE)!.turns[0].reply).toBe('Build green.')
  expect(restored.store.message('steer-post')!.turns[0].reply).toBe('Linter clean.')
  expect(restored.store.pendingReplyIntents(0)).toEqual([])
})

it('leaves the posts before a woken line in the history the member reads next', async () => {
  const { store, groupId, woke } = room()
  store.append({
    id: 'other',
    groupId,
    author: { kind: 'owner' },
    text: 'Is the deploy window still Friday?',
    createdAt: 10,
    turns: [
      {
        operationId: 'other',
        botId: 'bot-1',
        botName: 'Bob',
        avatar: null,
        agent: 'claude',
        sessionId: 'bot-group-member-bob',
        reply: 'Friday still.'
      }
    ]
  })
  await woke(memberChat([say('The build finished green.')]))
  expect(store.messages(groupId).map(({ id }) => id)).toEqual(['original', 'other', LINE])
  const scout = { botId: 'bot-0', sessionId: SESSION }
  // The woken turn read none of the room, so the member was last asked by the original post; its
  // own reply is not said back to it.
  expect(JSON.parse(botGroupContext(store.messages(groupId), new Map(), scout))).toEqual([
    { author: { kind: 'owner' }, text: 'Is the deploy window still Friday?' }
  ])
})

it('settles a turn mail woke on its own mail line, as before', async () => {
  const { store, groupId, original, woke } = room()
  store.append({
    id: 'mail:report',
    groupId,
    rootRequestId: original.id,
    rootSequence: original.sequence,
    author: { kind: 'bot', id: 'bot-0', name: 'Scout' },
    text: 'Scout followed up',
    createdAt: 5,
    turns: [
      {
        operationId: 'mail-op',
        botId: 'bot-0',
        botName: 'Scout',
        avatar: null,
        agent: 'claude',
        sessionId: SESSION,
        mailbox: true
      }
    ]
  })
  await woke(memberChat([say('Worker done, build green.')], { opener: 'mail-op' }))
  expect(store.messages(groupId).map(({ id }) => id)).toEqual(['original', 'mail:report'])
  expect(store.message('mail:report')!.turns[0].reply).toBe('Worker done, build green.')
})

it('posts nothing for a turn Orca’s own continue opened', async () => {
  const { store, groupId, woke } = room()
  await woke(
    memberChat([say('Picking up where I left off.')], { opener: 'continue', orcaContinue: true })
  )
  expect(store.messages(groupId).map(({ id }) => id)).toEqual(['original'])
})

it('posts nothing for a Claude turn whose record names an unread message by its own id', async () => {
  const { store, groupId, woke } = room()
  const chat = memberChat([say('Build green.')])
  const named = 'claude:session:echo'
  chat.snapshot.items = chat.snapshot.items.map((item) =>
    item.itemId === 'turn-1' && item.body.kind === 'turn'
      ? { ...item, body: { ...item.body, userItemId: named } }
      : item
  )
  canonicalItemIds.mockResolvedValueOnce([
    { itemId: named, canonicalItemId: agentJournalSubmissionKey('unread') }
  ])
  await woke(chat)
  expect(store.messages(groupId).map(({ id }) => id)).toEqual(['original'])
  // An id the journal holds no alias of, as an older host's, is a woken turn's as before.
  canonicalItemIds.mockResolvedValueOnce([{ itemId: named, canonicalItemId: named }])
  await woke(chat)
  expect(store.messages(groupId).map(({ id }) => id)).toEqual(['original', LINE])
})

it('posts nothing for a turn whose record names a message this read lacks', async () => {
  const { store, groupId, woke } = room()
  const chat = memberChat([say('Build green.')], { opener: 'unread' })
  chat.snapshot.submissions = chat.snapshot.submissions.filter(
    ({ clientMessageId }) => clientMessageId !== 'unread'
  )
  await woke(chat)
  expect(store.messages(groupId).map(({ id }) => id)).toEqual(['original'])
})

/** Adds turn `at` to the chat with `steps`: one Orca's own `send` opened, or one the member woke in. */
function addTurn(
  { snapshot: { items, submissions } }: ReturnType<typeof memberChat>,
  at: number,
  steps: AgentJournalItemBody[],
  send?: string
) {
  const turnItemId = `turn-${at}`
  const prompt = send ? agentJournalSubmissionKey(send) : turnItemId
  const add = (itemId: string, body: AgentJournalItemBody) =>
    items.push({
      itemId,
      sequence: items.length + 1,
      revision: 1,
      observedAt: 40,
      turnScope: { kind: 'turn', turnItemId },
      body
    })
  if (send) {
    add(prompt, { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Continue' }] })
    submissions.push(
      journalSubmission({
        clientMessageId: send,
        ...ORCA_SEND,
        answeredInTurn: { turnItemId, via: 'start' }
      })
    )
  }
  add(turnItemId, { kind: 'turn', turnId: String(at), state: 'completed', userItemId: prompt })
  steps.forEach((body, step) => add(`${turnItemId}-step-${step}`, body))
}

it('carries a cut woken turn’s answer on in its own line, once, and leaves the post before it', async () => {
  const { groups, store, groupId, original, restart, woke } = room()
  store.update({ ...original, turns: [{ ...original.turns[0], reply: 'Build started.' }] })
  const chat = memberChat([tool], { outcome: 'failure' })
  await woke(chat)
  expect(store.messages(groupId).map(({ id }) => id)).toEqual(['original'])
  addTurn(chat, 2, [say('@Bob the build is green')], 'continue-1')
  await noteBotGroupMemberReply(groups.runtime, SESSION, '2')
  const lines = ['original', LINE, `handoff:${LINE}:bot-1`]
  expect(store.messages(groupId).map(({ id }) => id)).toEqual(lines)
  expect(store.message(LINE)!.turns[0].reply).toBe('@Bob the build is green')
  addTurn(chat, 3, [say('@Bob the linter is clean too')], 'continue-2')
  await noteBotGroupMemberReply(groups.runtime, SESSION, '3')
  await vi.waitFor(() => expect(groups.deliveries.size).toBe(0))
  const restored = restart()
  for (const turnId of ['1', '2', '3', '2']) {
    await noteBotGroupMemberReply(restored.runtime, SESSION, turnId)
  }
  expect(restored.store.messages(groupId).map(({ id }) => id)).toEqual(lines)
  expect(restored.store.message(LINE)).toMatchObject({
    rootRequestId: 'original',
    text: '@Bob the linter is clean too',
    turns: [{ reply: '@Bob the linter is clean too', handedOff: ['bot-1'] }]
  })
  expect(restored.store.message('original')!.turns[0].reply).toBe('Build started.')
  await vi.waitFor(() => expect(restored.deliveries.size).toBe(0))
})

it('hangs the line of a later wake under the person’s post steered into the woken turn before', async () => {
  const { groups, store, groupId, woke } = room()
  postFor(store, groupId, 'steer-post')
  const chat = steeredChat([tool], [{ post: 'steer-post', after: [say('Linter clean.')] }])
  await woke(chat)
  addTurn(chat, 2, [say('Deploy finished.')])
  await noteBotGroupMemberReply(groups.runtime, SESSION, '2')
  expect(store.message(wokenGroupReplyLineId(SESSION, '2'))).toMatchObject({
    rootRequestId: 'steer-post',
    turns: [{ reply: 'Deploy finished.' }]
  })
  expect(store.message('steer-post')!.turns[0].reply).toBe('Linter clean.')
})

it('gives an answer Orca carries on after a cut woken turn to the person’s post steered into it', async () => {
  const { groups, store, groupId, original, woke } = room()
  store.update({ ...original, turns: [{ ...original.turns[0], reply: 'Build started.' }] })
  postFor(store, groupId, 'steer-post')
  const chat = steeredChat([tool], [{ post: 'steer-post', after: [tool] }], { outcome: 'failure' })
  await woke(chat)
  addTurn(chat, 2, [say('Linter clean.')], 'continue')
  await noteBotGroupMemberReply(groups.runtime, SESSION, '2')
  expect(store.message('original')!.turns[0].reply).toBe('Build started.')
  expect(store.message('steer-post')!.turns[0].reply).toBe('Linter clean.')
  expect(store.messages(groupId).map(({ id }) => id)).toEqual(['original', 'steer-post'])
})
