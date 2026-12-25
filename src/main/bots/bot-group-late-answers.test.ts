// Every end of a member's work is saved at its own place in the room, once, and the other members
// read the room in that order.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { agentJournalSubmissionKey } from '../../shared/agent-session/journal/agent-session-journal-item-key'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission,
  AgentJournalTurnItem
} from '../../shared/agent-session/journal/agent-session-journal-types'
import type { BotGroup } from '../../shared/bots/bot-group'
import { createBotGroupJournalIndexer } from '../../shared/bots/bot-group-journal'
import { readBotGroupDisplayTurn } from '../../shared/bots/bot-group-turn-end'
import { isBotGroupPersonPost } from '../../shared/bots/bot-group-turn-takeovers'
import { botGroupRoomTimeline } from '../../shared/bots/bot-group-room-order'
import {
  readBotGroupTranscript,
  reduceBotGroupTranscript
} from '../../shared/bots/bot-group-transcript'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { noteBotGroupMemberReply, resumeBotGroupReplies } from './bot-group-latest'
import { runtimeBotGroups } from './bot-group-runtime'
import { mailRoot } from './bot-group-mail-root'
import { remoteVisibleHistory } from './bot-group-remote-question'
import { isGroupTurnStopped } from './bot-group-stopped-turn'
import { reserveGroupTurns } from './bot-group-turn-reservation'
import { journalSubmission, ORCA_SEND } from './bot-journal-submission.test-fixture'

type Chat = { items: AgentJournalRenderItem[]; submissions: AgentJournalSubmission[] }
const { chats, reading } = vi.hoisted(() => {
  const reading: { wait: Promise<void> | null } = { wait: null }
  return { chats: new Map<string, Chat>(), reading }
})
vi.mock('./hosts/bot-structured-host', async (load) => ({
  ...(await load<Record<string, unknown>>()),
  requireStructuredHost: async () => ({
    journalReads: (sessionId: string) => ({
      operationWindow: async () => {
        const { items, submissions } = chats.get(sessionId) ?? { items: [], submissions: [] }
        const snapshot = { items: [...items], submissions: [...submissions] }
        await reading.wait
        return { snapshot, complete: true }
      },
      operationSent: async () => true
    })
  })
}))
beforeEach(() => {
  chats.clear()
  reading.wait = null
})

const session = (bot: string) => `bot-group-member-${bot}`
const BOTS = ['juno', 'milo'].map((id) => ({
  id,
  name: id,
  hostId: 'local',
  avatar: null,
  agent: 'claude'
}))
let clock = 100

/** Writes one of `bot`'s turns to its chat; `opener` null: the bot opened it by itself. */
function turn(
  bot: string,
  id: string,
  opener: string | null,
  words: string | null,
  rest: Partial<AgentJournalTurnItem> & {
    orca?: true
    steer?: { operationId: string; words: string }
  } = {}
): void {
  const chat = chats.get(session(bot)) ?? { items: [], submissions: [] }
  chats.set(session(bot), chat)
  const { orca, steer, ...body } = rest
  const at = (clock += 1)
  const add = (itemId: string, item: AgentJournalRenderItem['body']) =>
    chat.items.push({
      itemId,
      revision: 1,
      sequence: chat.items.length + 1,
      observedAt: at,
      turnScope: { kind: 'turn', turnItemId: id },
      body: item
    })
  const say = (itemId: string, role: 'user' | 'assistant', text: string) =>
    add(itemId, { kind: 'message', role, blocks: [{ type: 'text', text }] })
  const ask = (operationId: string, via: 'start' | 'steer') => {
    chat.submissions.push(
      journalSubmission({
        clientMessageId: operationId,
        answeredInTurn: { turnItemId: id, via },
        ...(orca ? ORCA_SEND : {})
      })
    )
    say(agentJournalSubmissionKey(operationId), 'user', operationId)
  }
  if (opener) {
    ask(opener, 'start')
  }
  add(id, {
    kind: 'turn',
    turnId: id,
    state: 'completed',
    outcome: 'success',
    userItemId: opener ? agentJournalSubmissionKey(opener) : id,
    startedAt: at,
    completedAt: at,
    ...body
  })
  if (words) {
    say(`${id}-words`, 'assistant', words)
  }
  if (steer) {
    ask(steer.operationId, 'steer')
    say(`${id}-more`, 'assistant', steer.words)
  }
}

function room(threadId?: string) {
  const directory = mkdtempSync(join(tmpdir(), 'orca-posted-places-'))
  const path = join(directory, 'orchestration.db')
  let db = new OrchestrationDb(path)
  onTestFinished(() => {
    db.close()
    rmSync(directory, { recursive: true, force: true })
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: settling and room reads use only these runtime ports.
  const runtime = {
    getOrchestrationDb: () => db,
    getExistingOrchestrationDbForReceipts: () => db,
    bots: { assertEnabled: () => {}, enabled: () => true, list: () => BOTS },
    notifyBotGroupsChanged: () => {}
  } as unknown as OrcaRuntimeService
  const members = BOTS.map(({ id }) => ({ botId: id, sessionId: session(id) }))
  const elsewhere = BOTS.map(({ id }) => ({ botId: id, sessionId: `${session(id)}-main` }))
  const group: BotGroup = {
    id: 'room',
    name: 'Cafe',
    hostId: 'local',
    revision: 1,
    folder: '/work/cafe',
    folderWorkspaceId: 'folder:cafe',
    createdAt: 0,
    members: threadId ? elsewhere : members,
    ...(threadId ? { threads: [{ id: threadId, createdAt: 0, members }] } : {}),
    replyMode: { kind: 'all' }
  }
  const at = () => runtimeBotGroups(runtime)
  at().store.put(group)
  return {
    group,
    get groups() {
      return at()
    },
    post(id: string, bots: string[], thread = threadId) {
      return at().store.append({
        id,
        groupId: group.id,
        ...(thread ? { threadId: thread } : {}),
        author: { kind: 'owner' },
        text: `${id}?`,
        createdAt: (clock += 1),
        turns: bots.map((bot) => ({
          operationId: `${id}-${bot}`,
          botId: bot,
          botName: bot,
          avatar: null,
          agent: 'claude' as const,
          sessionId: session(bot),
          placed: true as const
        }))
      })
    },
    ended: (bot: string, id: string) => noteBotGroupMemberReply(runtime, session(bot), id),
    restart() {
      db.close()
      db = new OrchestrationDb(path)
      return at()
    },
    /** The room as a client draws it: each post by id, each answer by its words, `^id` its link. */
    async shown() {
      const page = await readBotGroupTranscript(
        async (query) =>
          at().read({ groupId: group.id, ...(threadId ? { threadId } : {}), ...query }),
        null
      )
      return botGroupRoomTimeline(page.messages, page.replies).flatMap((row) => [
        ...(row.requester ? [`${row.requester.name} asks`] : []),
        ...(row.detached || row.author.kind === 'bot' ? [] : [row.id]),
        ...row.turns.flatMap(({ reply, outcome }) =>
          reply === undefined && !outcome
            ? []
            : [`${reply ?? outcome}${row.question ? ` ^${row.question.id}` : ''}`]
        )
      ])
    },
    async read(bot: string) {
      const { contexts } = await reserveGroupTurns(
        at(),
        at().store.room('room', threadId),
        threadId,
        at().runtime.bots.list(),
        [bot]
      )
      const lines: { text: string }[] = JSON.parse([...contexts.values()][0]!)
      return lines.map(({ text }) => text)
    }
  }
}

it.each([undefined, 'bot-group-thread-1'])(
  'puts a slow answer last with its question, and the other member reads it (thread %s)',
  async (thread) => {
    const cafe = room(thread)
    cafe.post('slow', ['juno'])
    cafe.post('quick', ['milo'])
    turn('milo', 'm1', 'quick-milo', 'Fourteen seats.')
    await cafe.ended('milo', 'm1')
    if (thread) {
      cafe.group.threads = undefined
      cafe.post('other room', [], 'bot-group-thread-2')
    }
    turn('juno', 'j1', 'slow-juno', 'Northbean fits best.')
    await cafe.ended('juno', 'j1')
    expect(await cafe.shown()).toEqual([
      'slow',
      'quick',
      'Fourteen seats.',
      'Northbean fits best. ^slow'
    ])
    expect(await cafe.read('milo')).toEqual(['Northbean fits best.'])
  }
)

it('keeps every answer of members that end at the same moment, once', async () => {
  const cafe = room()
  cafe.post('both', ['juno', 'milo'])
  turn('juno', 'j1', 'both-juno', 'From Juno')
  turn('milo', 'm1', 'both-milo', 'From Milo')
  await Promise.all([cafe.ended('milo', 'm1'), cafe.ended('juno', 'j1'), cafe.ended('juno', 'j1')])
  expect(await cafe.shown()).toEqual(['both', 'From Juno', 'From Milo'])
})

it('puts an answer that ends while a post is being sent below it, so the member it asks reads it later', async () => {
  const cafe = room()
  cafe.post('slow', ['juno'])
  cafe.post('quick', ['milo'])
  turn('milo', 'm1', 'quick-milo', 'Fourteen.')
  await cafe.ended('milo', 'm1')
  const { store } = cafe.groups
  const gate = Promise.withResolvers<void>()
  reading.wait = gate.promise
  const sending = cafe.groups.send({
    groupId: 'room',
    messageId: 'next',
    text: '@milo next?',
    revision: 1
  })
  await vi.waitFor(() => expect(cafe.groups.queues.has('room')).toBe(true))
  await new Promise((resolve) => setImmediate(resolve))
  turn('juno', 'j1', 'slow-juno', 'Northbean.')
  reading.wait = null
  const ended = cafe.ended('juno', 'j1')
  // Time to finish, were it not to wait for the send.
  for (let turns = 0; turns < 100; turns += 1) {
    await new Promise((resolve) => setImmediate(resolve))
  }
  gate.resolve()
  await Promise.all([sending, ended])
  const context = store.pendingContext(store.message('next')!.turns[0]!.operationId) ?? '[]'
  expect(context).not.toContain('Northbean.')
  expect(await cafe.shown()).toEqual(['slow', 'quick', 'Fourteen.', 'next', 'Northbean. ^slow'])
  expect(await cafe.read('milo')).toEqual(['Northbean.'])
})

it.each(['before its end was noted', 'before its place was saved'])(
  'places an answer once when Orca stopped %s',
  async (crash) => {
    const cafe = room()
    cafe.post('slow', ['juno'])
    cafe.post('quick', [])
    turn('juno', 'j1', 'slow-juno', 'Northbean.')
    if (crash.includes('place')) {
      vi.spyOn(cafe.groups.store, 'transaction').mockImplementationOnce(() => {
        throw new Error('stopped')
      })
      await expect(cafe.ended('juno', 'j1')).rejects.toThrow('stopped')
    }
    expect(await cafe.shown()).toEqual(['slow', 'quick'])
    const restored = cafe.restart()
    await resumeBotGroupReplies(restored, () => true)
    await resumeBotGroupReplies(restored, () => true)
    expect(await cafe.shown()).toEqual(['slow', 'quick', 'Northbean. ^slow'])
  }
)

it('reads an answer once when another member was asked between its end and the restart', async () => {
  const cafe = room()
  cafe.post('slow', ['juno'])
  turn('juno', 'j1', 'slow-juno', 'Northbean.')
  expect(await cafe.read('milo')).toEqual(['slow?'])
  cafe.post('quick', ['milo'])
  await resumeBotGroupReplies(cafe.restart(), () => true)
  expect(await cafe.shown()).toEqual(['slow', 'quick', 'Northbean. ^slow'])
  expect(await cafe.read('milo')).toEqual(['Northbean.'])
  cafe.post('next', ['milo'])
  expect(await cafe.read('milo')).toEqual([])
})

it('finds an answer and a report lost to a crash however far back their posts are', async () => {
  const cafe = room()
  cafe.post('photos', ['juno'])
  turn('juno', 'j1', 'photos-juno', 'Started.')
  await cafe.ended('juno', 'j1')
  cafe.post('slow', ['milo'])
  for (let count = 0; count < 201; count += 1) {
    cafe.post(`post-${count}`, [])
  }
  turn('juno', 'j2', null, 'The photos are ready.', { originTurnItemId: 'j1' })
  turn('milo', 'm1', 'slow-milo', 'Fourteen.')
  const restored = cafe.restart()
  await resumeBotGroupReplies(restored, () => true)
  await resumeBotGroupReplies(restored, () => true)
  expect((await cafe.shown()).slice(-3)).toEqual([
    'post-200',
    'The photos are ready. ^photos',
    'Fourteen. ^slow'
  ])
})

it('places stopped and failed work where it ended, and moves it when Orca carries it on', async () => {
  const cafe = room()
  cafe.post('stopped', ['juno'])
  cafe.post('failed', ['milo'])
  turn('juno', 'j1', 'stopped-juno', null, { state: 'interrupted', outcome: 'cancellation' })
  turn('milo', 'm1', 'failed-milo', 'Half', { outcome: 'failure' })
  await cafe.ended('juno', 'j1')
  await cafe.ended('milo', 'm1')
  cafe.post('later', [])
  expect(await cafe.shown()).toEqual([
    'stopped',
    'failed',
    'cancellation ^stopped',
    'failure ^failed',
    'later'
  ])
  // Ended by a clock set back since: the later end still counts.
  turn('milo', 'm2', 'go-on', 'All done.', { orca: true, completedAt: 1 })
  await cafe.ended('milo', 'm2')
  expect(await cafe.shown()).toEqual([
    'stopped',
    'failed',
    'cancellation ^stopped',
    'later',
    'All done. ^failed'
  ])
})

it('still finds the question of a moved answer, for its worker, its hand-off and a Stop', async () => {
  const cafe = room()
  const { db } = cafe.groups
  const slow = cafe.post('slow', ['juno'])
  const runId = db.createRun({
    objective: 'Coffee',
    coordinatorHandle: 'term_cafe',
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: null
  }).id
  const { dispatch } = db.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: 9,
    taskSpec: 'Ask the suppliers',
    taskRunId: runId,
    startOptions: {}
  })
  cafe.groups.store.bindWorker(dispatch.id, 'slow-juno')
  cafe.post('aside', [])
  turn('juno', 'j1', 'slow-juno', '@milo please check Northbean.')
  await cafe.ended('juno', 'j1')
  await cafe.ended('juno', 'j1')
  expect(await cafe.shown()).toEqual([
    'slow',
    'aside',
    '@milo please check Northbean. ^slow',
    'juno asks'
  ])
  const { store } = cafe.groups
  expect(store.message('handoff:slow-juno:milo')).toMatchObject({
    rootRequestId: 'slow',
    rootSequence: slow.sequence
  })
  cafe.post('later', [])
  const report = () => {
    const mail = db.insertMessage({
      runId,
      from: `dispatch:${dispatch.id}`,
      to: `orca_session_id:${session('juno')}`,
      subject: 'All three answered',
      type: 'worker_done'
    })
    return mailRoot(cafe.groups, 'room', store.memberOf(session('juno'))!.member, mail)
  }
  expect(report()).toMatchObject({ rootRequestId: 'slow', rootSequence: slow.sequence })
  // A Stop at the question itself: everything the answer started was stopped with it.
  store.put({
    ...cafe.group,
    members: cafe.group.members.map((member) => ({
      ...member,
      stoppedThroughSequence: slow.sequence
    }))
  })
  const answer = store.operationMessage('slow-juno')!
  expect(isGroupTurnStopped(cafe.groups, answer, answer.turns[0]!)).toBe(true)
  expect(report()?.rootRequestId).toBe(`reports:${session('juno')}`)
})

it('gives each of two posts to one member its own answer', async () => {
  const cafe = room()
  cafe.post('first', ['juno'])
  cafe.post('second', ['juno'])
  turn('juno', 'j1', 'first-juno', 'One')
  await cafe.ended('juno', 'j1')
  turn('juno', 'j2', 'second-juno', 'Two')
  await cafe.ended('juno', 'j2')
  expect(await cafe.shown()).toEqual(['first', 'second', 'One ^first', 'Two ^second'])
})

it('keeps what was said before a follow-up joined under its own question', async () => {
  const cafe = room()
  cafe.post('first', ['juno'])
  cafe.post('aside', [])
  cafe.post('follow-up', ['juno'])
  turn('juno', 'j1', 'first-juno', 'So far', {
    steer: { operationId: 'follow-up-juno', words: 'The rest' }
  })
  await cafe.ended('juno', 'j1')
  expect(await cafe.shown()).toEqual(['first', 'So far', 'aside', 'follow-up', 'The rest'])
})

it('shows a joined follow-up and its answer in a client that still reads the chat', async () => {
  const cafe = room()
  cafe.post('first', ['juno'])
  cafe.post('follow-up', ['juno'])
  cafe.post('aside', [])
  turn('juno', 'j1', 'first-juno', 'So far', {
    steer: { operationId: 'follow-up-juno', words: 'The rest' }
  })
  await cafe.ended('juno', 'j1')
  const { messages } = cafe.groups.read({ groupId: 'room' })
  const rows = botGroupRoomTimeline(messages)
  const people = new Set(
    rows.filter(isBotGroupPersonPost).flatMap(({ turns }) => turns.map((t) => t.operationId))
  )
  const read = createBotGroupJournalIndexer()(
    chats.get(session('juno'))!,
    rows.flatMap(({ turns }) => turns.map((t) => t.operationId)),
    undefined,
    (id) => people.has(id)
  )
  const drawn = rows.flatMap(({ turns }) =>
    turns.map((saved) => readBotGroupDisplayTurn(saved, read))
  )
  expect(drawn.map(({ turn, openerKeepsTurn }) => [turn.reply, openerKeepsTurn])).toEqual([
    ['So far', false],
    ['The rest', false]
  ])
})

it('sends a member on another computer an answer whose question is further back than its history', async () => {
  const cafe = room()
  const { sequence } = cafe.post('slow', ['juno'])
  for (let count = 0; count < 45; count += 1) {
    cafe.post(`post-${count}`, [])
  }
  turn('juno', 'j1', 'slow-juno', 'Northbean.')
  await cafe.ended('juno', 'j1')
  const { store } = cafe.groups
  const history = store.roomMessages('room', undefined, 40)
  const seen = (joinedAfter: number) =>
    remoteVisibleHistory(history, { joinedAfter }, (id) => store.message(id)).map(({ id }) => id)
  expect(seen(sequence)).toEqual(['reply:slow-juno'])
  expect(seen(0)).toEqual([])
})

it('shows how work was stopped in a client that still holds its question as running', async () => {
  const cafe = room()
  cafe.post('slow', ['juno'])
  const read = () => cafe.groups.read({ groupId: 'room' })
  const before = read()
  for (let count = 0; count < 39; count += 1) {
    cafe.post(`post-${count}`, [])
  }
  const kept = reduceBotGroupTranscript(before, { kind: 'recent', page: read() })
  cafe.post('last', [])
  turn('juno', 'j1', 'slow-juno', null, { state: 'interrupted', outcome: 'cancellation' })
  await cafe.ended('juno', 'j1')
  const { messages } = reduceBotGroupTranscript(kept, { kind: 'recent', page: read() })!
  expect(messages[0]!.turns[0]).not.toHaveProperty('outcome')
  expect(
    botGroupRoomTimeline(messages).flatMap(({ id, turns }) => turns.map((t) => [id, t.outcome]))
  ).toEqual([['reply:slow-juno', 'cancellation']])
})

it('gives clients of any release each answer as a line of its own, and a mark they hide', async () => {
  const cafe = room()
  cafe.post('slow', ['juno'])
  cafe.post('quick', [])
  turn('juno', 'j1', 'slow-juno', 'Northbean.')
  await cafe.ended('juno', 'j1')
  const page = cafe.groups.read({ groupId: 'room' })
  expect(page.messages.map(({ id }) => id)).toEqual(['slow', 'quick', 'reply:slow-juno'])
  expect(page.messages[0]!.turns).toMatchObject([
    { operationId: 'slow-juno', reply: null, openerKeepsTurn: true }
  ])
  // Released clients put a line that names its root back up under that post.
  expect(page.messages[2]).not.toHaveProperty('rootRequestId')
  expect(page.messages[2]).not.toHaveProperty('rootSequence')
})

it.each([
  ['known', 'j1', 'The photos are ready. ^photos'],
  ['not recorded', undefined, 'The photos are ready.']
])('posts a report a member makes by itself, its request %s', async (_, origin, shown) => {
  const cafe = room()
  cafe.post('photos', ['juno'])
  turn('juno', 'j1', 'photos-juno', 'Started.')
  await cafe.ended('juno', 'j1')
  cafe.post('seats', [])
  turn('juno', 'j2', null, 'The photos are ready.', { originTurnItemId: origin })
  await cafe.ended('juno', 'j2')
  await cafe.ended('juno', 'j2')
  expect(await cafe.shown()).toEqual(['photos', 'Started.', 'seats', shown])
  expect(await cafe.read('milo')).toContain('The photos are ready.')
})

it('names no request for a report from a turn two posts shared', async () => {
  const cafe = room()
  cafe.post('first', ['juno'])
  cafe.post('second', ['juno'])
  turn('juno', 'j1', 'first-juno', 'So far', {
    steer: { operationId: 'second-juno', words: 'Started.' }
  })
  await cafe.ended('juno', 'j1')
  cafe.post('later', [])
  turn('juno', 'j2', null, 'Ready.', { originTurnItemId: 'j1' })
  await cafe.ended('juno', 'j2')
  expect((await cafe.shown()).at(-1)).toBe('Ready.')
})

it('posts no report of its own after a Stop, and none that says nothing', async () => {
  const cafe = room()
  const { sequence } = cafe.post('photos', ['juno'])
  turn('juno', 'j1', 'photos-juno', 'Started.')
  await cafe.ended('juno', 'j1')
  turn('juno', 'j2', null, 'NO_REPLY')
  await cafe.ended('juno', 'j2')
  const { members } = cafe.group
  cafe.groups.store.put({
    ...cafe.group,
    members: members.map((member) => ({ ...member, stoppedThroughSequence: sequence }))
  })
  turn('juno', 'j3', null, 'Ready.', { originTurnItemId: 'j1' })
  await cafe.ended('juno', 'j3')
  expect(await cafe.shown()).toEqual(['photos', 'Started.'])
})

it('keeps the earlier answer when Orca carries on a report a restart cut', async () => {
  const cafe = room()
  cafe.post('photos', ['juno'])
  turn('juno', 'j1', 'photos-juno', 'Started.')
  await cafe.ended('juno', 'j1')
  turn('juno', 'j2', null, 'Half of', { state: 'interrupted' })
  await cafe.ended('juno', 'j2')
  turn('juno', 'j3', 'go-on', 'The photos are ready.', { orca: true })
  await cafe.ended('juno', 'j3')
  expect(await cafe.shown()).toEqual(['photos', 'Started.', 'The photos are ready.'])
})
