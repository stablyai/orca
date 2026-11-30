import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { BotItem, BotItemEvent } from '../../../../../shared/bots/bot-items'

const comment = vi.fn<(...args: unknown[]) => Promise<unknown>>()
const reread = vi.fn()
vi.mock('../../bots/items/use-bot-items', () => ({ commentOnBotItem: comment }))
vi.mock('../../bots/items/use-bot-item-view', () => ({ rereadBotItemView: reread }))
vi.mock('../../bots/bot-presentation', () => ({
  botErrorMessage: (error: unknown) => String(error)
}))

const { sendNativeChatItemAnswer } = await import('./native-chat-item-answer-send')
const { nativeChatBotAskState } = await import('./native-chat-bot-ask-state')
const { readNativeChatItemAnswerTarget, setNativeChatItemAnswerTarget } =
  await import('./native-chat-item-answer-target')

const SCOPE = 'structured:session-1'
const TARGET = {
  bot: { hostId: 'local', id: 'bot-1' },
  uid: 'item-7',
  itemNumber: 7,
  questionEventId: 'e-2',
  sender: 'Quill',
  excerpt: 'CSV or JSON?',
  rowId: 'note-1'
} as const

beforeEach(() => {
  comment.mockReset()
  reread.mockReset()
  setNativeChatItemAnswerTarget(SCOPE, TARGET)
})
afterEach(() => setNativeChatItemAnswerTarget(SCOPE, null))

it('posts the words once to the bound ask, as an answer that needs the ask still open, and clears the target', async () => {
  comment.mockResolvedValue({ eventId: 'e-3' })
  const onError = vi.fn()
  await expect(sendNativeChatItemAnswer(SCOPE, TARGET, 'CSV', onError)).resolves.toBe(true)
  expect(comment).toHaveBeenCalledTimes(1)
  const [bot, uid, text, , , questionId, plain, , , answersOpenQuestion] = comment.mock.calls[0]!
  expect({ bot, uid, text, questionId, plain, answersOpenQuestion }).toEqual({
    bot: TARGET.bot,
    uid: 'item-7',
    text: 'CSV',
    questionId: 'e-2',
    plain: false,
    answersOpenQuestion: true
  })
  expect(readNativeChatItemAnswerTarget(SCOPE)).toBeNull()
  expect(reread).toHaveBeenCalledWith(TARGET.bot, 'item-7')
})

it('keeps the target on a refusal, says why, and retries the same words with the same request', async () => {
  comment.mockRejectedValueOnce(Object.assign(new Error('changed'), { code: 'item_changed' }))
  const onError = vi.fn()
  await expect(sendNativeChatItemAnswer(SCOPE, TARGET, 'CSV', onError)).resolves.toBe(false)
  expect(onError).toHaveBeenCalledWith(
    'That question was answered or changed. Your reply is still here.'
  )
  const kept = readNativeChatItemAnswerTarget(SCOPE)
  expect(kept?.questionEventId).toBe('e-2')
  const firstRequest = comment.mock.calls[0]![4]
  comment.mockResolvedValueOnce({ eventId: 'e-3' })
  await sendNativeChatItemAnswer(SCOPE, kept!, 'CSV', onError)
  expect(comment.mock.calls[1]![4]).toBe(firstRequest)
})

it('keeps a newer Reply made while a send was out', async () => {
  let land: (value: unknown) => void = () => {}
  comment.mockReturnValue(new Promise((resolve) => (land = resolve)))
  const sent = sendNativeChatItemAnswer(SCOPE, TARGET, 'CSV', vi.fn())
  const newer = { ...TARGET, uid: 'item-8', questionEventId: 'e-9' }
  setNativeChatItemAnswerTarget(SCOPE, newer)
  land({ eventId: 'e-3' })
  await sent
  expect(readNativeChatItemAnswerTarget(SCOPE)?.uid).toBe('item-8')
})

const ASK = {
  questions: [{ prompt: 'CSV or JSON?', options: [{ label: 'CSV' }, { label: 'JSON' }] }]
}
const askEvent: BotItemEvent = {
  id: 'e-2',
  kind: 'commented',
  actor: { kind: 'bot', botId: 'bot-1', chatId: 'chat' } as never,
  data: { text: 'CSV or JSON?', ask: ASK },
  at: 2
}
const item = (status: BotItem['status']): BotItem =>
  ({
    uid: 'item-7',
    number: 7,
    title: 'Export default',
    status,
    question: status === 'needs_you' ? { eventId: 'e-2', text: 'CSV or JSON?' } : null
  }) as unknown as BotItem

it('shows the open question and its quick replies while the ask waits', () => {
  const state = nativeChatBotAskState(item('needs_you'), [askEvent], true)
  expect(state.kind).toBe('open')
  expect(state.kind === 'open' && state.askId).toBe('e-2')
  expect(state.kind === 'open' && state.decision.replies.map((reply) => reply.label)).toEqual([
    'CSV',
    'JSON'
  ])
})

it('goes quiet with the answer once the owner answered', () => {
  const answer: BotItemEvent = {
    id: 'e-3',
    kind: 'commented',
    actor: { kind: 'owner' } as never,
    data: { text: 'CSV', answers: 'e-2' },
    at: 3
  }
  expect(nativeChatBotAskState(item('working'), [askEvent, answer], true)).toEqual({
    kind: 'settled',
    question: 'CSV or JSON?',
    answer: 'CSV'
  })
})

it('waits for the item read before deciding', () => {
  expect(nativeChatBotAskState(null, [], false)).toEqual({ kind: 'loading' })
})
