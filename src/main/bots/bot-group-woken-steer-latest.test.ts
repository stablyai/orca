// A room's sidebar row after a woken turn a person's post steered into: that post's reply where its
// stretch answered, else the woken turn's own reply, unless the room moved on since.
import { expect, it, onTestFinished, vi } from 'vitest'
import type { AgentJournalItemBody } from '../../shared/agent-session/journal/agent-session-journal-types'
import { runKeyedSerializedOperation } from '../../shared/concurrency/keyed-serialized-operations'
import { clearHostQuitPending, markHostQuitPending } from '../startup/quit/host-shutdown-state'
import { noteBotGroupMemberReply, resumeBotGroupReplies } from './bot-group-latest'
import { wokenGroupReplyLineId } from './bot-group-woken-reply'
import {
  STEER_SESSION,
  say,
  steeredTurnChat,
  wokenSteerRoom
} from './bot-group-woken-steer-room.test-fixture'
import { journalSubmission, ORCA_SEND } from './bot-journal-submission.test-fixture'

const journal = vi.hoisted(() => vi.fn())
const operationSent = vi.hoisted(() => vi.fn(async () => true))
vi.mock('./hosts/bot-structured-host', async (load) => ({
  ...(await load<Record<string, unknown>>()),
  requireStructuredHost: async () => ({
    journalReads: () => ({ operationWindow: journal, operationSent })
  })
}))
vi.mock('./bot-mail-chat', async (load) => ({
  ...(await load<Record<string, unknown>>()),
  closeMemberChat: async () => {}
}))

const LINE = wokenGroupReplyLineId(STEER_SESSION, '1')
const tool: AgentJournalItemBody = {
  kind: 'tool-call',
  name: 'Read',
  input: {},
  state: 'completed'
}
const answers = {
  reply: [say('Build green.')],
  none: [say('Checking'), tool],
  quiet: [say('NO_REPLY')]
}
const steerAnswers = {
  reply: [say('Linter clean.')],
  none: [tool],
  quiet: [say('NO_REPLY')]
}

/** A woken turn that said `woken` before the person post `steer-post` steered in and `steered`
 *  after it, its end read once. */
async function steeredWake(woken: keyof typeof answers, steered: keyof typeof steerAnswers) {
  const room = wokenSteerRoom()
  room.post('steer-post')
  const chat = steeredTurnChat(answers[woken], [
    { post: 'steer-post', after: steerAnswers[steered] }
  ])
  journal.mockReset()
  journal.mockResolvedValue(chat)
  return { ...room, chat }
}

const latestText = (store: ReturnType<typeof wokenSteerRoom>['store']) =>
  store.listing()[0].latest?.text

it.each([
  ['a reply', 'reply', 'a reply', 'reply', 'Linter clean.'],
  ['a reply', 'reply', 'no reply', 'none', 'Build green.'],
  ['a reply', 'reply', 'NO_REPLY', 'quiet', 'Build green.'],
  ['no reply', 'none', 'a reply', 'reply', 'Linter clean.'],
  ['NO_REPLY', 'quiet', 'a reply', 'reply', 'Linter clean.'],
  ['no reply', 'none', 'no reply', 'none', 'Post steer-post'],
  ['NO_REPLY', 'quiet', 'NO_REPLY', 'quiet', 'Post steer-post']
] as const)(
  'shows %s before the steer and %s after it as the row says',
  async (_, woken, __, steered, shown) => {
    const { groups, store } = await steeredWake(woken, steered)
    await noteBotGroupMemberReply(groups.runtime, STEER_SESSION, '1')
    expect(latestText(store)).toBe(shown)
  }
)

it.each([
  ['the woken reply', 'none'],
  ['the steered post’s reply', 'reply']
] as const)('keeps a post saved after the woken turn ended over %s', async (_, steered) => {
  const { groups, store, post } = await steeredWake('reply', steered)
  let place!: () => void
  const placed = new Promise<void>((resolve) => {
    place = resolve
  })
  const noted = noteBotGroupMemberReply(groups.runtime, STEER_SESSION, '1', undefined, placed)
  await vi.waitFor(() => expect(store.pendingReplyIntents(0)).toHaveLength(1))
  post('later')
  place()
  await noted
  expect(store.message(LINE)?.turns[0].reply).toBe('Build green.')
  expect(latestText(store)).toBe('Post later')
})

it.each([
  ['the steered post’s reply', 'reply', 'Linter clean.'],
  ['the woken reply', 'none', 'Build green.']
] as const)(
  'keeps %s on the row however often the end is read again',
  async (_, steered, shown) => {
    const { groups, restart } = await steeredWake('reply', steered)
    markHostQuitPending()
    onTestFinished(clearHostQuitPending)
    await noteBotGroupMemberReply(groups.runtime, STEER_SESSION, '1')
    const restored = restart()
    clearHostQuitPending()
    await resumeBotGroupReplies(restored, () => true)
    await noteBotGroupMemberReply(restored.runtime, STEER_SESSION, '1')
    await noteBotGroupMemberReply(restored.runtime, STEER_SESSION, '1')
    expect(restored.store.message(LINE)?.turns[0].reply).toBe('Build green.')
    expect(latestText(restored.store)).toBe(shown)
    expect(restored.store.pendingReplyIntents(0)).toEqual([])
  }
)

it.each([
  ['failed', { outcome: 'failure' as const }],
  ['cancelled', { state: 'interrupted' as const }]
])('posts nothing to the row for a %s woken turn a person’s post steered into', async (_, end) => {
  const room = wokenSteerRoom()
  room.post('steer-post')
  const chat = steeredTurnChat(answers.reply, [{ post: 'steer-post', after: steerAnswers.reply }])
  chat.snapshot.items = chat.snapshot.items.map((item) =>
    item.itemId === 'turn-1' && item.body.kind === 'turn'
      ? { ...item, body: { ...item.body, ...end } }
      : item
  )
  journal.mockReset()
  journal.mockResolvedValue(chat)
  await noteBotGroupMemberReply(room.groups.runtime, STEER_SESSION, '1')
  expect(room.store.message(LINE)).toBeNull()
  expect(latestText(room.store)).toBe('Post steer-post')
})

/** Turn `at` of `chat`, which Orca's continue opened and which answered `text`. */
function carryOn(chat: ReturnType<typeof steeredTurnChat>, at: number, text: string): void {
  const turnItemId = `turn-${at}`
  const prompt = `${turnItemId}-prompt`
  const add = (itemId: string, body: AgentJournalItemBody) =>
    chat.snapshot.items.push({
      itemId,
      sequence: chat.snapshot.items.length + 1,
      revision: 1,
      observedAt: 40,
      turnScope: { kind: 'turn', turnItemId },
      body
    })
  add(prompt, { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Continue' }] })
  chat.snapshot.submissions.push(
    journalSubmission({
      clientMessageId: `continue-${at}`,
      ...ORCA_SEND,
      answeredInTurn: { turnItemId, via: 'start' }
    })
  )
  add(turnItemId, { kind: 'turn', turnId: String(at), state: 'completed', userItemId: prompt })
  add(`${turnItemId}-step-0`, say(text))
}

it.each([
  ['no later post', false, 'The linter is clean too.'],
  ['an owner’s post made after the turn ended', true, 'Post later']
])(
  'keeps the row right for carried on ends noted before their line was stored, with %s',
  async (_, posted, shown) => {
    const { groups, store, groupId } = wokenSteerRoom()
    const chat = steeredTurnChat([tool], [])
    chat.snapshot.items = chat.snapshot.items.map((item) =>
      item.itemId === 'turn-1' && item.body.kind === 'turn'
        ? { ...item, body: { ...item.body, outcome: 'failure' as const } }
        : item
    )
    carryOn(chat, 2, 'The build is green.')
    carryOn(chat, 3, 'The linter is clean too.')
    journal.mockReset()
    journal.mockResolvedValue(chat)
    let place!: () => void
    const placed = new Promise<void>((resolve) => {
      place = resolve
    })
    const noted = ['2', '3'].map((turnId) =>
      noteBotGroupMemberReply(groups.runtime, STEER_SESSION, turnId, undefined, placed)
    )
    await vi.waitFor(() => expect(store.pendingReplyIntents(0)).toHaveLength(2))
    if (posted) {
      // Stamped past every turn here, so the line stored next reads before it.
      store.append(
        {
          id: 'later',
          groupId,
          author: { kind: 'owner' },
          text: 'Post later',
          createdAt: 9_999_999_999_999,
          turns: []
        },
        undefined,
        ({ text }) => text
      )
    }
    place()
    await Promise.all(noted)
    expect(store.message(LINE)?.turns[0].reply).toBe('The linter is clean too.')
    expect(latestText(store)).toBe(shown)
  }
)

it('leaves the row to an owner’s post a carried on end was noted after', async () => {
  const { groups, store, groupId } = wokenSteerRoom()
  const chat = steeredTurnChat([tool], [])
  chat.snapshot.items = chat.snapshot.items.map((item) =>
    item.itemId === 'turn-1' && item.body.kind === 'turn'
      ? { ...item, body: { ...item.body, outcome: 'failure' as const } }
      : item
  )
  carryOn(chat, 2, 'The build is green.')
  carryOn(chat, 3, 'The linter is clean too.')
  journal.mockReset()
  journal.mockResolvedValue(chat)
  let place!: () => void
  const placed = new Promise<void>((resolve) => {
    place = resolve
  })
  const first = noteBotGroupMemberReply(groups.runtime, STEER_SESSION, '2', undefined, placed)
  await vi.waitFor(() => expect(store.pendingReplyIntents(0)).toHaveLength(1))
  store.append(
    {
      id: 'later',
      groupId,
      author: { kind: 'owner' },
      text: 'Post later',
      createdAt: 9_999_999_999_999,
      turns: []
    },
    undefined,
    ({ text }) => text
  )
  place()
  await first
  await noteBotGroupMemberReply(groups.runtime, STEER_SESSION, '3')
  expect(store.message(LINE)?.turns[0].reply).toBe('The linter is clean too.')
  expect(latestText(store)).toBe('Post later')
})

it('saves the steered post’s answer while the woken line cannot be posted', async () => {
  const { groups, store, restart, chat } = await steeredWake('reply', 'reply')
  let unreadable = true
  journal.mockImplementation(async (query: { turnShape?: boolean }) => {
    if (unreadable && query.turnShape) {
      throw new Error('operation lookup failed')
    }
    return chat
  })
  await expect(noteBotGroupMemberReply(groups.runtime, STEER_SESSION, '1')).rejects.toThrow(
    'operation lookup failed'
  )
  expect(store.message(LINE)).toBeNull()
  expect(store.message('steer-post')?.turns[0].reply).toBe('Linter clean.')
  expect(store.pendingReplyIntents(0)).toHaveLength(1)
  unreadable = false
  const restored = restart()
  await resumeBotGroupReplies(restored, () => true)
  expect(restored.store.message(LINE)?.turns[0].reply).toBe('Build green.')
  expect(latestText(restored.store)).toBe('Linter clean.')
  expect(restored.store.pendingReplyIntents(0)).toEqual([])
})

/** A woken turn that called a tool, failed, and was carried on twice by Orca's continue. */
function twiceCarriedOn(second: string, third: string) {
  const chat = steeredTurnChat([tool], [])
  chat.snapshot.items = chat.snapshot.items.map((item) =>
    item.itemId === 'turn-1' && item.body.kind === 'turn'
      ? { ...item, body: { ...item.body, outcome: 'failure' as const } }
      : item
  )
  carryOn(chat, 2, second)
  const beforeThird = structuredClone(chat)
  carryOn(chat, 3, third)
  return { beforeThird, chat }
}

it('keeps the newer answer when an older end’s settlement finishes after it', async () => {
  const { groups, store } = wokenSteerRoom()
  const { beforeThird, chat } = twiceCarriedOn('The build is green.', 'The linter is clean too.')
  let release!: () => void
  const held = new Promise<void>((resolve) => {
    release = resolve
  })
  let reads = 0
  journal.mockReset()
  journal.mockImplementation(async (query: { turnShape?: boolean }) => {
    reads += 1
    if (reads === 1) {
      return beforeThird
    }
    // The older end stalls looking up its operation.
    if (reads === 2 && query.turnShape) {
      await held
      return beforeThird
    }
    return chat
  })
  const older = noteBotGroupMemberReply(groups.runtime, STEER_SESSION, '2')
  await vi.waitFor(() => expect(reads).toBe(2))
  await noteBotGroupMemberReply(groups.runtime, STEER_SESSION, '3')
  expect(store.message(LINE)?.turns[0].reply).toBe('The linter is clean too.')
  release()
  await older
  expect(store.message(LINE)?.turns[0].reply).toBe('The linter is clean too.')
  expect(latestText(store)).toBe('The linter is clean too.')
})

it('wakes nobody a superseded answer named while its hand-off was waiting', async () => {
  const { groups, store, groupId } = wokenSteerRoom()
  const { beforeThird, chat } = twiceCarriedOn('@Bob check the build.', 'No need, it is green.')
  let release!: () => void
  const busy = new Promise<void>((resolve) => {
    release = resolve
  })
  // Another of the room's queued writes is still running.
  const other = runKeyedSerializedOperation(groups.queues, groupId, () => busy)
  journal.mockReset()
  journal.mockResolvedValue(beforeThird)
  const older = noteBotGroupMemberReply(groups.runtime, STEER_SESSION, '2')
  await vi.waitFor(() => expect(store.message(LINE)?.turns[0].reply).toBe('@Bob check the build.'))
  journal.mockResolvedValue(chat)
  const newer = noteBotGroupMemberReply(groups.runtime, STEER_SESSION, '3')
  await vi.waitFor(() => expect(store.message(LINE)?.turns[0].reply).toBe('No need, it is green.'))
  release()
  await Promise.all([other, older, newer])
  expect(store.messages(groupId, 20).filter(({ id }) => id.startsWith('handoff:'))).toEqual([])
  expect(store.message(LINE)?.turns[0].handedOff).toEqual([])
})
