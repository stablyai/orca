import { expect, it, vi } from 'vitest'
import type { ChatIncoming } from '#shared/plugins/workers/plugin-chat-protocol'
import type { ConversationWatchListener } from '../../external-conversations/external-conversation-events'
import { ChatAppQuestions } from './chat-app-questions'

const ACCOUNT = 'acme.my-app/my-app/chat.example.com/scout'
const ASKED_AT = 1_800_000_000_000
const IN_DIRECT = { chat: { id: 'dm', kind: 'direct' as const } }
const WHICH = { kind: 'unsupported', promptId: 'p1', text: 'Which one?', byReply: true }

/** Shows `prompt` in the chat, and gives `message` to it as what somebody writes then. */
async function answerIn(place: string, prompt: object, message: Partial<ChatIncoming>) {
  const key = { source: 'plugin' as const, externalId: `${ACCOUNT}:${place}` }
  const answer = vi.fn(async () => ({ outcome: 'accepted' }))
  const seam = {
    watch: (_target: unknown, listener: ConversationWatchListener) => {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only what a question reads of the event.
      listener({
        kind: 'prompt',
        conversation: key,
        prompt
      } as never)
      return () => undefined
    },
    linkedChat: () => null,
    receipts: { known: () => false, run: (...[, , , , run]: (() => Promise<unknown>)[]) => run!() },
    answer
  }
  // The first time the account is not connected.
  const say = vi
    .fn(async () => ({ kind: 'done', id: 'post-1', sentAt: ASKED_AT }))
    .mockResolvedValueOnce({ kind: 'later', id: '', sentAt: 0 })
  const working = { handle: () => undefined }
  const state = {
    ready: async () => undefined,
    datesAll: () => true,
    chatNow: (_account: string, chat: string) => chat,
    asked: () => undefined,
    saved: async () => undefined,
    wasQuestion: (_account: string, _chat: string, post: string) => post === 'post-1'
  }
  const outbox = { say, connectionOf: () => undefined }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a question uses only these members.
  const deps = { seam: () => seam, host: () => ({}), outbox, state, working } as never
  const questions = new ChatAppQuestions(deps)
  questions.watch()
  await vi.waitFor(() => expect(say).toHaveBeenCalledTimes(1))
  await new Promise((resolve) => setImmediate(resolve))
  questions.watch(true)
  await vi.waitFor(() => expect(say).toHaveBeenCalledTimes(2))
  await new Promise((resolve) => setImmediate(resolve))
  const written = {
    id: 'q2',
    sender: { id: 'maya', name: 'Maya' },
    text: 'the blue one',
    addressed: 'nobody' as const,
    forwarded: []
  }
  const room = { id: 'room:1', kind: 'group' as const }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the real seam and asker are not reached.
  const unread = [seam, key, 'room/q2', {}] as unknown as [never, typeof key, string, never]
  const isDone = await questions.answered(
    ...unread,
    { chat: room, ...written, ...message },
    () => true
  )
  return { isDone, answers: answer.mock.calls, said: say.mock.calls.map((call) => call.at(2)) }
}

it.each([
  ['a reply to the question', { replyTo: { id: 'post-1' } }, true],
  ['words to the assistant in a group', { addressed: 'me' as const, sentAt: ASKED_AT + 1 }, true],
  ['words to nobody in a group', { sentAt: ASKED_AT + 1 }, false],
  ['words to somebody else', { addressed: 'others' as const, sentAt: ASKED_AT + 1 }, false],
  ['a reply to something else', { replyTo: { id: 'post-0' }, addressed: 'me' as const }, false],
  ['later words in a direct chat', { ...IN_DIRECT, sentAt: ASKED_AT + 1 }, true],
  ['words written with the question', { ...IN_DIRECT, sentAt: ASKED_AT }, false],
  ['words that nobody knows the time of', IN_DIRECT, false],
  ['timeless words to the assistant', { addressed: 'me' as const }, false]
])('takes %s as the answer: %s', async (_what, message, answers) => {
  const place = 'chat' in message ? 'dm:direct' : 'room%3A1:reply/q1'
  const { isDone, answers: given } = await answerIn(place, WHICH, message)
  expect(isDone).toBe(answers)
  expect(given).toHaveLength(answers ? 1 : 0)
})

const options = [
  { id: 'a', label: 'Tea' },
  { id: 'b', label: 'Coffee' }
]
const DRINK = { kind: 'question', promptId: 'p1', question: 'Tea or coffee?', options }
const APPROVAL = { kind: 'approval', promptId: 'p1', tool: 'Bash', options }

// An approval by a stray "1" would let the assistant do something nobody allowed.
it.each([
  ['the number of a choice', DRINK, '2', 'b'],
  ['the words of a choice', DRINK, ' coffee! ', 'b'],
  [
    'a number that two choices claim',
    { ...DRINK, options: [{ id: 'a', label: '2' }, options[1]] },
    '2',
    null
  ],
  ['words that fit no choice', DRINK, 'milk', null],
  ['a number for an approval', APPROVAL, '1', undefined],
  ['a number for what Orca itself asks', { ...DRINK, raisedBy: 'orca' }, '1', undefined],
  ['other words while the assistant works on', { ...DRINK, outlivesTurn: true }, 'milk', undefined]
])('reads %s in a thread or a direct chat', async (_what, prompt, text, choice) => {
  // In a group nobody sees what Orca itself asks.
  const isDirect = 'raisedBy' in prompt
  const place = isDirect ? 'dm:direct' : 'room%3A1:thread/t1'
  const inThread = { thread: 't1', addressed: 'me' as const }
  const message = { ...(isDirect ? IN_DIRECT : inThread), text, sentAt: ASKED_AT + 1 }
  const { isDone, answers, said } = await answerIn(place, prompt, message)
  expect(isDone).toBe(choice !== undefined)
  expect(answers.map((call: unknown[]) => call[3])).toEqual(choice ? [{ optionId: choice }] : [])
  expect(said.slice(2)).toEqual(
    choice === null ? [expect.stringContaining('none of the choices')] : []
  )
})
