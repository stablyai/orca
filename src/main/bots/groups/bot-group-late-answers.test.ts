// Every end of a member's work is saved at its own place in the room, once, and the other members
// read the room in that order.
import { NO_MOVING_BOTS, SWITCHED_ON_RECORDS } from '../move/no-moving-bots.test-fixture'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission,
  AgentJournalTurnItem
} from '#shared/agent-session/journal/agent-session-journal-types'
import type { BotGroup, BotGroupMessage } from '#shared/bots/groups/bot-group'
import { createBotGroupJournalIndexer } from '#shared/bots/groups/bot-group-journal'
import { readBotGroupDisplayTurn } from '#shared/bots/groups/bot-group-turn-end'
import { isBotGroupPersonPost } from '#shared/bots/groups/bot-group-turn-takeovers'
import { botGroupPeerLine } from '#shared/bots/groups/bot-group-peer-line'
import { botGroupRoomTimeline } from '#shared/bots/groups/bot-group-room-order'
import {
  readBotGroupTranscript,
  reduceBotGroupTranscript,
  type BotGroupTranscript
} from '#shared/bots/groups/bot-group-transcript'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { noteBotGroupMemberReply, resumeBotGroupReplies } from './bot-group-latest'
import { runtimeBotGroups } from './bot-group-runtime'
import { mailRoot } from './bot-group-mail-root'
import { remoteVisibleHistory } from './bot-group-remote-question'
import { isGroupTurnStopped } from './bot-group-stopped-turn'
import placedReplyRoom from './bot-group-placed-replies.test-fixture.json'
import { reserveGroupTurns } from './bot-group-turn-reservation'
import { journalSubmission, ORCA_SEND } from '../chats/bot-journal-submission.test-fixture'

type Chat = { items: AgentJournalRenderItem[]; submissions: AgentJournalSubmission[] }
const { chats, reading } = vi.hoisted(() => {
  const reading: { wait: Promise<void> | null } = { wait: null }
  return { chats: new Map<string, Chat>(), reading }
})
vi.mock('../hosts/bot-structured-host', async (load) => ({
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
    recoveredAt?: number
  } = {}
): void {
  const chat = chats.get(session(bot)) ?? { items: [], submissions: [] }
  chats.set(session(bot), chat)
  const { orca, steer, recoveredAt, ...body } = rest
  const at = (clock += 1)
  const add = (itemId: string, item: AgentJournalRenderItem['body']) =>
    chat.items.push({
      itemId,
      revision: 1,
      sequence: chat.items.length + 1,
      observedAt: at,
      recoveredAt,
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
  const dbs = { getOrchestrationDb: () => db, getExistingOrchestrationDbForReceipts: () => db }
  const records = { ...SWITCHED_ON_RECORDS, list: () => BOTS }
  const window = { windowOwnership: { isFrozenForQuit: () => false } }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: settling and room reads use only these runtime ports.
  const runtime = {
    parts: { bots: { notifyBotGroupsChanged: () => {}, records }, orchestration: dbs, window }
  } as unknown as OrcaRuntimeService
  const members = BOTS.map(({ id }) => ({ botId: id, sessionId: session(id) }))
  const group: BotGroup = {
    id: 'room',
    name: 'Cafe',
    hostId: 'local',
    revision: 1,
    folder: '/work/cafe',
    folderWorkspaceId: 'folder:cafe',
    createdAt: 0,
    members: threadId ? members.map((m) => ({ ...m, sessionId: `${m.sessionId}-main` })) : members,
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
      return botGroupRoomTimeline(page.messages, page.replies, page.hasEarlier).flatMap((row) => [
        ...(row.requester ? [`${row.requester.name} asks`] : []),
        ...(row.detached || row.author.kind === 'bot' ? [] : [row.id]),
        ...row.turns.flatMap(({ reply, outcome }) =>
          reply === undefined && !outcome
            ? []
            : [
                `${reply ?? outcome}${row.question ? ` ^${row.question.from?.operationId ?? row.question.id}` : ''}`
              ]
        )
      ])
    },
    /** A line for mail `bot` got, whose turn is `mail-<bot>`. */
    mail(bot: string, rest: Partial<BotGroupMessage> = {}, saved: { placed?: true } = {}) {
      const { turns, sequence: _place, ...line } = at().store.message('photos')!
      return at().store.append({
        ...line,
        id: `mail:${bot}`,
        author: { kind: 'bot', id: bot, name: bot },
        text: `${bot} followed up`,
        ...rest,
        turns: [{ ...turns[0]!, operationId: `mail-${bot}`, botId: bot, botName: bot }].map(
          ({ placed: _placed, reply: _reply, frozenItems: _items, ...turn }) => ({
            ...turn,
            sessionId: session(bot),
            mailbox: true as const,
            ...saved
          })
        )
      })
    },
    async read(bot: string) {
      const { contexts } = await reserveGroupTurns(
        at(),
        at().store.room('room', threadId),
        threadId,
        at().runtime.parts.bots.records.list(),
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

// Else the bot goes, leaves the room, and never answers the post.
it('ends the move of the bot that a post asks', async () => {
  const turnsAway = vi.spyOn(NO_MOVING_BOTS, 'turnsAway')
  const text = '@milo next?'
  await room().groups.send({ groupId: 'room', messageId: 'next', text, revision: 1 })
  expect(turnsAway.mock.calls).toEqual([['milo']])
  turnsAway.mockRestore()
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
  const runId = db.runs.createRun({
    objective: 'Coffee',
    coordinatorHandle: 'term_cafe',
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: null
  }).id
  const { dispatch } = db.workerStarts.createStartingWorkerDispatch({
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
    const mail = db.messages.insertMessage({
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

it.each([
  ['a report', undefined, ['The photos are ready.']],
  ['an answer to a prompt typed outside Orca, which stays private', 'claude:native:prompt', []]
])('keeps the earlier answer when Orca carries on %s', async (_, userItemId, shown) => {
  const cafe = room()
  cafe.post('photos', ['juno'])
  turn('juno', 'j1', 'photos-juno', 'Started.')
  await cafe.ended('juno', 'j1')
  turn('juno', 'j2', null, 'Half of', {
    state: 'interrupted',
    ...(userItemId ? { userItemId } : {})
  })
  await cafe.ended('juno', 'j2')
  turn('juno', 'j3', 'go-on', 'The photos are ready.', { orca: true })
  await cafe.ended('juno', 'j3')
  expect(await cafe.shown()).toEqual(['photos', 'Started.', ...shown])
})

it('puts a report last, naming no request it did not save, when the release before wrote its line', async () => {
  const cafe = room()
  const { sequence } = cafe.post('photos', ['juno'])
  cafe.mail('juno', { mailFollowUp: true, rootRequestId: 'photos', rootSequence: sequence })
  cafe.post('later', [])
  expect(await cafe.read('milo')).toEqual(['photos?', 'juno followed up', 'later?'])
  cafe.post('ask', ['milo'])
  turn('juno', 'j1', 'mail-juno', 'Report done.')
  // A read of the room between the end and its saving keeps nothing in the old place.
  await cafe.read('milo')
  await cafe.ended('juno', 'j1')
  expect(await cafe.shown()).toEqual(['photos', 'later', 'ask', 'Report done.'])
  // Its line was read before; only the report is new.
  expect(await cafe.read('milo')).toEqual(['Report done.'])
})

it('quotes what the member that asked wrote, and never the post of a person for its question', async () => {
  const cafe = room()
  const { sequence } = cafe.post('photos', ['juno'])
  const words = '- Coffee is planned.\n- @milo please\n  check **Northbean**.'
  turn('juno', 'j1', 'photos-juno', words)
  await cafe.ended('juno', 'j1')
  const asked = cafe.groups.store.message('handoff:photos-juno:milo')!.turns[0]!.operationId
  // As a release before saved one, too: it kept no words.
  cafe.mail('milo', {
    rootRequestId: 'photos',
    rootSequence: sequence,
    requester: { id: 'juno', name: 'juno' }
  })
  cafe.post('later', [])
  turn('milo', 'm1', asked, 'Verified.')
  await cafe.ended('milo', 'm1')
  turn('milo', 'm2', 'mail-milo', 'Mailed.')
  await cafe.ended('milo', 'm2')
  // Work it went on with by itself still answers the same question.
  turn('milo', 'm3', null, 'And ordered.', { originTurnItemId: 'm1' })
  await cafe.ended('milo', 'm3')
  const quoted = {
    id: 'photos',
    text: 'Coffee is planned. @milo please check Northbean.',
    from: { id: 'juno', name: 'juno', operationId: 'photos-juno' }
  }
  const rows = botGroupRoomTimeline(cafe.groups.read({ groupId: 'room' }).messages)
  expect(
    rows.map((row) => [
      row.author.kind === 'owner' ? row.id : botGroupPeerLine(row),
      row.turns.map(({ reply }) => reply),
      row.question
    ])
  ).toEqual([
    ['photos', [words], undefined],
    ['later', [], undefined],
    [{ kind: 'asked', from: 'juno', to: 'milo' }, ['Verified.'], quoted],
    [{ kind: 'asked', from: 'juno', to: 'milo' }, ['Mailed.'], undefined],
    [null, ['And ordered.'], quoted]
  ])
  // What milo had read when it was asked still holds.
  expect(await cafe.read('milo')).toEqual(['later?'])
})

it('recovers a report the release before left unsettled, and none of its unposted ones', async () => {
  const cafe = room()
  const { sequence } = cafe.post('photos', ['juno'])
  const { store } = cafe.groups
  const photos = store.message('photos')!
  store.update({
    ...photos,
    turns: photos.turns.map(({ placed: _placed, ...old }) => ({
      ...old,
      reply: 'Started.',
      frozenItems: [
        {
          itemId: 'tool',
          revision: 1,
          sequence: 1,
          observedAt: 1,
          body: { kind: 'tool-call', name: 'Set', input: { placed: true }, state: 'completed' }
        }
      ]
    }))
  })
  cafe.mail('juno', { mailFollowUp: true, rootRequestId: 'photos', rootSequence: sequence })
  turn('juno', 'own', null, 'Never posted.')
  turn('juno', 'j1', 'mail-juno', 'Report done.')
  await resumeBotGroupReplies(cafe.restart(), () => true)
  expect(await cafe.shown()).toEqual(['photos', 'Started.', 'Report done.'])
})

it('finds a lost report, also once the first question moved, and posts none of unknown work', async () => {
  const cafe = room()
  cafe.post('quick', ['milo'])
  turn('milo', 'm1', 'quick-milo', 'Fourteen.')
  await cafe.ended('milo', 'm1')
  cafe.post('slow', ['juno'])
  turn('milo', 'own', null, 'Milo, by itself.')
  turn('milo', 'unknown', null, 'Private.', { originTurnItemId: 'gone' })
  cafe.post('later', [])
  turn('juno', 'j1', 'slow-juno', 'Northbean.')
  await cafe.ended('juno', 'j1')
  const line = cafe.groups.store.message('reply:slow-juno')!
  cafe.groups.store.update({ ...line, createdAt: (clock += 100) })
  await resumeBotGroupReplies(cafe.restart(), () => true)
  expect((await cafe.shown()).slice(-2)).toEqual(['Northbean. ^slow', 'Milo, by itself.'])
})

it('posts no old report after an answer that was running during the update lands late', async () => {
  const cafe = room()
  const { turns, ...question } = cafe.post('slow', ['juno'])
  cafe.groups.store.update({
    ...question,
    turns: turns.map(({ placed: _placed, ...before }) => before)
  })
  turn('milo', 'own', null, '@juno please order the old beans.')
  cafe.post('later', [])
  turn('juno', 'j1', 'slow-juno', 'Northbean.')
  await cafe.ended('juno', 'j1')
  await resumeBotGroupReplies(cafe.restart(), () => true)
  expect(await cafe.shown()).toEqual(['slow', 'later', 'Northbean. ^slow'])
})

it('saves what else ended while Orca was closed when one answer fails', async () => {
  const cafe = room()
  cafe.post('all', ['juno', 'milo'])
  cafe.post('aside', [])
  turn('milo', 'm1', 'all-milo', 'Milo first')
  turn('juno', 'j1', 'all-juno', 'Juno second')
  turn('milo', 'm2', null, 'Milo third')
  const restored = cafe.restart()
  const save = restored.store.repost.bind(restored.store)
  const owner = { live: true }
  vi.spyOn(restored.store, 'repost').mockImplementation((line) => {
    if (line.id === 'reply:all-milo') {
      throw new Error('damaged')
    }
    return save(line)
  })
  const append = restored.store.append.bind(restored.store)
  vi.spyOn(restored.store, 'append').mockImplementation((...line) => {
    // The last one: what failed waits for a later try, so this run can stop.
    owner.live &&= line[0].id !== `woken:${session('milo')}:m2`
    return append(...line)
  })
  void resumeBotGroupReplies(restored, () => owner.live)
  await vi.waitFor(() => expect(owner.live).toBe(false))
  expect(await cafe.shown()).toEqual(['all', 'aside', 'Juno second ^all', 'Milo third'])
  await resumeBotGroupReplies(cafe.restart(), () => true)
  expect((await cafe.shown()).at(-1)).toBe('Milo first ^all')
})

// Every agent's row keeps its start as its own time, with the end beside it, or when Orca found it cut.
it.each([
  ['Juno last', { completedAt: 900 }],
  ['unverifiable', { state: 'unverifiable', completedAt: undefined, recoveredAt: 900 }]
] as const)('orders what ended while Orca was closed by when it ended: %s', async (last, end) => {
  const cafe = room()
  cafe.post('both', ['juno', 'milo'])
  cafe.post('aside', [])
  turn('juno', 'j1', 'both-juno', 'Juno last', { outcome: undefined, ...end })
  turn('milo', 'm1', 'both-milo', 'Milo first', { completedAt: 800 })
  await resumeBotGroupReplies(cafe.restart(), () => true)
  const lines = cafe.groups.store.messages('room').slice(2)
  expect(lines.map(({ turns }) => turns[0]!.botId)).toEqual(['milo', 'juno'])
  const newest = last === 'Juno last' ? last : 'Milo first'
  expect(cafe.groups.store.listing()[0]?.latest?.text).toBe(newest)
})

it('keeps the link of a report that a restart cut and Orca carried on', async () => {
  const cafe = room()
  cafe.post('photos', ['juno'])
  turn('juno', 'j1', 'photos-juno', 'Started.')
  await cafe.ended('juno', 'j1')
  cafe.post('aside', [])
  turn('juno', 'j2', null, 'Half of', { state: 'interrupted', originTurnItemId: 'j1' })
  turn('juno', 'j3', 'go-on', 'The photos are ready.', { orca: true })
  await cafe.ended('juno', 'j3')
  expect((await cafe.shown()).at(-1)).toBe('The photos are ready. ^photos')
})

/** A room whose rows main wrote at 42167aa0258c, when a late answer's place was kept beside its
 *  line, and what it showed; `late` and `read` still run. */
function placedRoom() {
  const cafe = room()
  const { db } = cafe.groups.db
  const { shown, ...tables } = placedReplyRoom
  for (const [table, rows] of Object.entries(tables)) {
    for (const row of rows) {
      const slots = Object.keys(row).map(() => '?')
      db.prepare(`INSERT INTO ${table} VALUES (${slots.join()})`).run(...Object.values(row))
    }
  }
  const read = (kept: BotGroupTranscript | null) =>
    readBotGroupTranscript(async (query) => cafe.groups.read({ groupId: 'room', ...query }), kept)
  const rows = async () => {
    const page = await read(null)
    return botGroupRoomTimeline(page.messages, page.replies).map(({ id }) => id)
  }
  return { cafe, read, rows, shown }
}

it('shows rows of the release before in their order, and what ends since below them', async () => {
  const { cafe, rows, shown } = placedRoom()
  expect(await rows()).toEqual(shown)
  const [late, read] = ['late', 'read'].map((id) => cafe.groups.store.operationMessage(id)!.id)
  turn('milo', 'm1', 'late', 'The list is ready.')
  await cafe.ended('milo', 'm1')
  turn('juno', 'j1', 'read', 'Thanks, all done.')
  await cafe.ended('juno', 'j1')
  // An answer placed after the line that moved keeps its own place.
  const before = shown.filter((id) => id !== late && id !== read)
  expect(await rows()).toEqual([...before, late, read])
  await resumeBotGroupReplies(cafe.restart(), () => true)
  expect(await rows()).toEqual([...before, late, read])
})

it('reads every answer again for a phone that kept only the newest post', async () => {
  const { shown, read } = placedRoom()
  const page = await read(null)
  const kept = { ...page, messages: page.messages.slice(-1), replies: [] }
  const next = reduceBotGroupTranscript(kept, { kind: 'recent', page: await read(kept) })!
  expect(botGroupRoomTimeline(next.messages, next.replies).map(({ id }) => id)).toEqual(shown)
})

it('moves work that still runs below the answer that led to it, not what had ended', async () => {
  const cafe = room()
  const { sequence, turns } = cafe.post('photos', ['juno'])
  const mail = (bot: string, id: string, parent: string) =>
    cafe.groups.store.append({
      id,
      groupId: 'room',
      author: { kind: 'bot', id: bot, name: bot },
      text: `${bot} followed up`,
      createdAt: (clock += 1),
      rootRequestId: 'photos',
      rootSequence: sequence,
      parentOperationIds: [parent],
      turns: [
        {
          ...turns[0]!,
          operationId: id,
          botId: bot,
          botName: bot,
          sessionId: session(bot),
          mailbox: true
        }
      ]
    })
  mail('milo', 'ended', 'photos-juno')
  turn('milo', 'm1', 'ended', '@juno please print.')
  await cafe.ended('milo', 'm1')
  const print = 'handoff:ended:juno'
  const printing = cafe.groups.store.message(print)!.turns[0]!.operationId
  await vi.waitFor(() => expect(cafe.groups.store.pending()).toEqual([]))
  mail('milo', 'running', 'photos-juno')
  mail('juno', 'other', 'elsewhere')
  cafe.post('later', [])
  turn('juno', 'j1', 'photos-juno', 'Asked milo.')
  await cafe.ended('juno', 'j1')
  const ids = cafe.groups.store.messages('room').map(({ id }) => id)
  expect(ids.join(' ')).toBe(
    `photos ended ${print} other later reply:photos-juno reply:${printing} running`
  )
  // What juno had read when it was asked to print still holds, until that turn never runs.
  expect(await cafe.read('juno')).toEqual(['juno followed up', 'later?'])
  await cafe.groups.settleWithdrawnTurns(session('juno'), [printing])
  expect(await cafe.read('juno')).toContain('@juno please print.')
})
