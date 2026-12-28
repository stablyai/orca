import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ChatPress, ChatSendResult } from '#shared/plugins/workers/plugin-chat-protocol'
import { makeTestBot } from '../../bots/core/bot.test-fixture'
import type { ConversationWatchListener } from '../../external-conversations/external-conversation-events'
import { formatConnectorApprovalSummary } from '../../external-conversations/external-conversation-approval-summary'
import { ChatAppPresses } from './chat-app-presses'
import { ChatAppQuestions } from './chat-app-questions'

const ACCOUNT = 'acme.my-app/my-app/chat.example.com/scout'
const PLACE = `${ACCOUNT}:room:thread/t1`
const account = {
  id: ACCOUNT,
  binding: 'b1',
  botId: 'bot-1',
  appName: 'My App',
  me: 'scout',
  owner: 'noor'
}
const NOOR = { id: 'noor', name: 'Noor *Lind*' }
const DRINK = {
  kind: 'question',
  promptId: 'p1',
  question: 'Tea or coffee?',
  options: [
    { id: 'a', label: 'Tea' },
    { id: 'b', label: 'Coffee' }
  ]
}

const APPROVAL = {
  kind: 'approval',
  promptId: 'p1',
  tool: 'Bash',
  summary: 'rm a <!-- and b --> for @maya',
  options: [
    { id: 'yes', label: 'Allow' },
    { id: 'no', label: 'Deny' }
  ]
}

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

/** One question on its way to a chat app that shows `most` buttons; `sent` ends each post. */
async function ask(
  sent: (buttons: unknown) => ChatSendResult | Promise<ChatSendResult> = () => ({
    kind: 'done',
    id: 'post-1'
  }),
  {
    most = 5,
    prompt = DRINK,
    place = PLACE
  }: { most?: number; prompt?: object; place?: string } = {}
) {
  let tell!: ConversationWatchListener
  const conversation = { source: 'plugin', externalId: place }
  const answer = vi.fn<(...args: unknown[]) => Promise<object>>(async () => ({
    outcome: 'accepted'
  }))
  const seam = {
    watch: (_target: unknown, listener: ConversationWatchListener) => {
      tell = listener
      return () => undefined
    },
    linkedChat: () => null,
    promptShown: vi.fn(),
    answer
  }
  const say = vi.fn(
    async (
      _account: string,
      _place: string,
      text: string,
      { buttons }: { buttons?: unknown; asWritten?: boolean }
    ) => ({
      ...(await sent(buttons)),
      text,
      sentTo: 't1'
    })
  )
  const edit = vi.fn(async (..._args: unknown[]) => ({ kind: 'done' }))
  const live = { can: ['edit'], limits: { text: { max: 60 }, buttons: { max: most } }, edit }
  const outbox = { say, connectionOf: () => live }
  const state = {
    ready: async () => undefined,
    datesAll: () => true,
    asked: () => undefined,
    saved: async () => undefined
  }
  const bot = makeTestBot({
    id: 'bot-1',
    members: [{ id: 'maya', name: 'Maya', source: 'plugin', workspaceId: ACCOUNT }]
  })
  const stop = vi.fn<() => Promise<object>>(async () => ({ note: 'Stopping…' }))
  const working = { handle: () => undefined, stop }
  const base = { seam: () => seam, host: () => ({}), outbox, state, working, bot: () => bot }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a question and a press use only these members.
  const questions = new ChatAppQuestions(base as never)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: as above.
  const presses = new ChatAppPresses({ ...base, questions } as never)
  questions.watch()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only what a question reads of the event.
  const news = (more: object) => tell({ kind: 'prompt', conversation, prompt, ...more } as never)
  news({})
  await vi.advanceTimersByTimeAsync(0)
  const ids = () => {
    const { buttons } = say.mock.calls[0]![3]
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: as the questions made them.
    return (buttons as { id: string }[]).map(({ id }) => id)
  }
  const press = (more: Partial<ChatPress> = {}, on = account) =>
    presses.pressed(on, {
      id: 'k1',
      at: { chat: 'room', thread: 't1', message: 'post-1' },
      button: ids()[1]!,
      sender: NOOR,
      ...more
    })
  return { answer, say, edit, seam, news, press, stop }
}

it('answers with the pressed choice once, and shows whose it was', async () => {
  const { answer, press, seam } = await ask()
  expect(seam.promptShown).toHaveBeenCalledOnce()
  const said = await press()
  expect(said).toEqual({
    post: {
      text: 'Tea or coffee?\n\n✓ Selected: Coffee by Noor \\*Lind\\*',
      buttons: []
    }
  })
  expect(answer.mock.calls[0]!.slice(2, 4)).toEqual(['p1', { optionId: 'b' }])
  // The chat app brings the press again, and somebody else presses the old post.
  expect(await press()).toEqual(said)
  expect(await press({ id: 'k2' })).toEqual({ note: expect.stringContaining('no longer') })
  expect(answer).toHaveBeenCalledOnce()
})

// Each of them would let somebody decide who may not, or answer another question.
it.each([
  ['somebody who may not', { sender: { id: 'ben' } }, account],
  ['another program', { sender: { id: 'noor', bot: true } }, account],
  ['another chat', { at: { chat: 'other', message: 'post-1' } }, account],
  ['another post', { at: { chat: 'room', message: 'post-2' } }, account],
  ['an old button', { button: 'abc-1' }, account],
  ['no choice', { button: 'x' }, account],
  ['another account', {}, { ...account, id: 'acme.my-app/my-app/other/scout' }]
])('takes no press of %s', async (_who, more, on) => {
  const { answer, press } = await ask()
  expect(await press(more, on)).toEqual({ note: expect.any(String) })
  expect(answer).not.toHaveBeenCalled()
  expect(await press({ id: 'k9', sender: { id: 'maya' } })).toHaveProperty('post')
})

it('never shows a yes before Orca has it, and closes the post later when that takes long', async () => {
  const { answer, press, edit } = await ask()
  const taken = Promise.withResolvers<object>()
  answer.mockReturnValue(taken.promise)
  const first = press()
  await vi.advanceTimersByTimeAsync(1_000)
  expect(await press({ id: 'k2' })).toEqual({ note: expect.stringContaining('already') })
  await vi.advanceTimersByTimeAsync(1_000)
  expect(await first).toEqual({})
  expect(edit).not.toHaveBeenCalled()
  taken.resolve({ outcome: 'accepted' })
  await vi.advanceTimersByTimeAsync(0)
  expect(edit.mock.calls[0]![1]).toMatchObject({ text: expect.stringContaining('Coffee') })
})

it('keeps the buttons when Orca could not take the answer', async () => {
  const { answer, press } = await ask()
  answer.mockResolvedValueOnce({ outcome: 'unknown', reason: 'writer_failed' })
  expect(await press()).toEqual({ note: expect.stringContaining('Check the question in Orca') })
  answer.mockRejectedValueOnce(new Error('disk is full'))
  expect(await press({ id: 'k2' })).toEqual({ note: expect.stringContaining('Check') })
  expect(await press({ id: 'k3' })).toHaveProperty('post')
})

it('takes a press on a post that Orca does not know to have arrived', async () => {
  const sent = Promise.withResolvers<ChatSendResult>()
  const { press, seam } = await ask(() => sent.promise)
  const early = press()
  sent.resolve({ kind: 'unknown' })
  expect(await early).toHaveProperty('post')
  expect(seam.promptShown).not.toHaveBeenCalled()
})

it('takes the buttons away when the question is answered in Orca', async () => {
  const { news, edit, press, answer, say } = await ask()
  news({ answered: true, answeredWith: 'Tea' })
  await vi.advanceTimersByTimeAsync(0)
  expect(edit.mock.calls[0]).toEqual([
    { chat: 'room', message: 'post-1', thread: 't1' },
    { text: 'Tea or coffee?\n\n✓ Selected: Tea in Orca', buttons: [] }
  ])
  expect(say).toHaveBeenCalledOnce()
  expect(await press()).toEqual({ note: expect.stringContaining('no longer') })
  expect(answer).not.toHaveBeenCalled()
})

it('asks in words when the buttons do not fit or the app refuses them', async () => {
  const refuses = await ask((buttons) =>
    buttons ? { kind: 'never', why: 'refused' } : { kind: 'done', id: 'post-1' }
  )
  expect(refuses.say.mock.calls.map(([, , text]) => text)[1]).toContain('2. Coffee')
  const few = await ask(undefined, { most: 1 })
  expect(few.say.mock.calls).toHaveLength(1)
  expect(few.say.mock.calls[0]![2]).toContain('2. Coffee')
})

it('shows all of what is to be allowed, and takes the press only of who may', async () => {
  const { say, press, answer } = await ask(undefined, { prompt: APPROVAL })
  const [, , text, { buttons, asWritten }] = say.mock.calls[0]!
  expect(text).toBe('Bash\n\nrm a <!-- and b --> for @maya')
  expect(asWritten).toBe(true)
  expect(buttons).toMatchObject([
    { label: 'Allow', style: 'good' },
    { label: 'Deny', style: 'bad' }
  ])
  expect(await press({ id: 'k2', sender: { id: 'ben' } })).toEqual({ note: expect.any(String) })
  expect(answer).not.toHaveBeenCalled()
  expect(await press()).toMatchObject({ post: { text: expect.stringContaining('✓ Deny by Noor') } })
  expect(answer.mock.calls[0]!.slice(2, 4)).toEqual(['p1', { optionId: 'no' }])
})

it('leaves an approval to Orca when the app cannot show every button', async () => {
  const { say } = await ask(undefined, { prompt: APPROVAL, most: 1 })
  expect(say.mock.calls[0]![2]).toMatch(/Answer in Orca/)
  expect(say.mock.calls[0]![2]).not.toContain('Allow')
  // Such as an approval that names a command only on its button.
  const label = `Always allow ${'x'.repeat(40)}`
  const long = { ...APPROVAL, options: [{ id: 'yes', label }] }
  const shown = await ask(undefined, { prompt: long })
  expect(shown.say.mock.calls[0]![2]).toContain(`• ${label}`)
})

it('hides what Orca itself asks from a group, buttons too', async () => {
  const prompt = { ...DRINK, raisedBy: 'orca' }
  const { say } = await ask(undefined, { prompt })
  expect(say.mock.calls[0]!.slice(2)).toEqual(['Needs attention in Orca.', expect.anything()])
  expect(say.mock.calls[0]![3].buttons).toBeUndefined()
  const direct = await ask(undefined, { prompt, place: `${ACCOUNT}:room:direct` })
  expect(direct.say.mock.calls[0]![3].buttons).toHaveLength(2)
})

it.each([
  ['a command that is also the description', { description: 'rm *.log *', detail: 'rm *.log *' }],
  ['a command without a detail', { description: 'rm *.log *', detail: null }],
  ['a command inside the description', { description: 'Run rm *.log *', detail: 'rm *.log *' }]
])('shows every sign of %s', (_what, body) => {
  const approval = {
    kind: 'approval' as const,
    title: 'Run a command?',
    options: [],
    resolution: {
      state: 'pending' as const,
      selectedOptionId: null,
      resolvedBy: null,
      resolvedAt: null
    },
    ...body
  }
  const options = { markdown: true, exact: true }
  // Outside a block an app would take the stars for italics and hide them.
  expect(formatConnectorApprovalSummary(approval, 'Run a command?', options)).toMatch(
    /```\nrm \*\.log \*\n```$/
  )
})

it('lets nobody stop the work who may not ask, and waits for no slow stop', async () => {
  const { press, stop, answer } = await ask()
  const button = 'stop-abc'
  expect(await press({ button, sender: { id: 'ben' } })).toEqual({
    note: expect.stringContaining('can stop this')
  })
  expect(stop).not.toHaveBeenCalled()
  stop.mockReturnValueOnce(new Promise(() => {}))
  const slow = press({ button, id: 'k2' })
  await vi.advanceTimersByTimeAsync(2_000)
  expect(await slow).toEqual({ note: 'Stopping…' })
  stop.mockRejectedValueOnce(new Error('gone'))
  expect(await press({ button, id: 'k3' })).toEqual({
    note: expect.stringContaining("Couldn't stop")
  })
  expect(answer).not.toHaveBeenCalled()
})
