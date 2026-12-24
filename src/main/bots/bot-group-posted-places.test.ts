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
import { botGroupRoomTimeline } from '../../shared/bots/bot-group-room-order'
import { readBotGroupTranscript } from '../../shared/bots/bot-group-transcript'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { noteBotGroupMemberReply, resumeBotGroupReplies } from './bot-group-latest'
import { runtimeBotGroups } from './bot-group-runtime'
import { reserveGroupTurns } from './bot-group-turn-reservation'
import { journalSubmission, ORCA_SEND } from './bot-journal-submission.test-fixture'

type Chat = { items: AgentJournalRenderItem[]; submissions: AgentJournalSubmission[] }
const { chats, reading } = vi.hoisted(() => {
  const reading: { wait: Promise<void> | null } = { wait: null }
  return { chats: new Map<string, Chat>(), reading }
})
vi.mock('./bot-structured-host', async (load) => ({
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
  const ended = cafe.ended('juno', 'j1')
  reading.wait = null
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
  turn('milo', 'm2', 'go-on', 'All done.', { orca: true })
  await cafe.ended('milo', 'm2')
  expect(await cafe.shown()).toEqual([
    'stopped',
    'failed',
    'cancellation ^stopped',
    'later',
    'All done. ^failed'
  ])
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

it('keeps what was said before a follow-up joined above that follow-up', async () => {
  const cafe = room()
  cafe.post('first', ['juno'])
  cafe.post('aside', [])
  cafe.post('follow-up', ['juno'])
  turn('juno', 'j1', 'first-juno', 'So far', {
    steer: { operationId: 'follow-up-juno', words: 'The rest' }
  })
  await cafe.ended('juno', 'j1')
  expect(await cafe.shown()).toEqual(['first', 'aside', 'So far ^first', 'follow-up', 'The rest'])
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

it('splits a report a person’s post joined: its own words, then the answer', async () => {
  const cafe = room()
  cafe.post('photos', ['juno'])
  turn('juno', 'j1', 'photos-juno', 'Started.')
  await cafe.ended('juno', 'j1')
  cafe.post('lemon', ['juno'])
  turn('juno', 'j2', null, 'The photos are ready.', {
    steer: { operationId: 'lemon-juno', words: 'The lemon cake is too small.' }
  })
  await cafe.ended('juno', 'j2')
  expect(await cafe.shown()).toEqual([
    'photos',
    'Started.',
    'The photos are ready.',
    'lemon',
    'The lemon cake is too small.'
  ])
})
