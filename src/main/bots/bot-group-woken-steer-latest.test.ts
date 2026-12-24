// A room's sidebar row after a woken turn a person's post steered into: that post's reply where its
// stretch answered, else the woken turn's own reply, unless the room moved on since.
import { expect, it, onTestFinished, vi } from 'vitest'
import type { AgentJournalItemBody } from '../../shared/agent-session/journal/agent-session-journal-types'
import { clearHostQuitPending, markHostQuitPending } from '../startup/quit/host-shutdown-state'
import { noteBotGroupMemberReply, resumeBotGroupReplies } from './bot-group-latest'
import { wokenGroupReplyLineId } from './bot-group-woken-reply'
import {
  STEER_SESSION,
  say,
  steeredTurnChat,
  wokenSteerRoom
} from './bot-group-woken-steer-room.test-fixture'

const journal = vi.hoisted(() => vi.fn())
const operationSent = vi.hoisted(() => vi.fn(async () => true))
vi.mock('./bot-structured-host', async (load) => ({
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
