import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ChatPress, ChatSendResult } from '#shared/plugins/workers/plugin-chat-protocol'
import { makeTestBot } from '../../bots/core/bot.test-fixture'
import type { ConversationWatchListener } from '../../external-conversations/external-conversation-events'
import { PROMPT_CUT_LINE } from '../../external-conversations/cut-prompt-text'
import { journalTruncationMarker } from '../../native-chat/agent-session-journal/item-lifecycle/journal-payload-bounds'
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
    place = PLACE,
    longest = 60
  }: { most?: number; prompt?: object; place?: string; longest?: number } = {}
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
    receipts: {
      known: () => false,
      run: (_key: unknown, _id: string, _way: string, _words: string[], go: () => unknown) => go()
    },
    answer
  }
  const say = vi.fn(
    async (_account: string, _place: string, text: string, { buttons }: { buttons?: unknown }) => ({
      ...(await sent(buttons)),
      post: text,
      sentTo: 't1'
    })
  )
  const edit = vi.fn(async (..._args: unknown[]) => ({ kind: 'done' }))
  const live = { can: ['edit'], limits: { text: { max: longest }, buttons: { max: most } }, edit }
  let open = live
  const outbox = { say, connectionOf: () => open }
  const reconnect = () => (open = { ...live })
  const state = {
    ready: async () => undefined,
    datesAll: () => true,
    chatNow: (_account: string, chat: string) => chat,
    isClosed: () => false,
    asked: () => undefined,
    saved: async () => undefined,
    wasQuestion: () => true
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
  await vi.waitFor(() => expect(say).toHaveBeenCalled())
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
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: an answer in words reads only what follows.
  const answered = questions.answered.bind(questions) as (...of: unknown[]) => Promise<boolean>
  const type = (text: string, more: object = { replyTo: { id: 'post-1' } }) => {
    const message = { text, chat: { id: 'room' }, sender: NOOR, ...more }
    return answered(seam, conversation, 'd1', {}, message, () => true)
  }
  return { answer, say, edit, seam, news, press, type, presses, bot, reconnect, stop, questions }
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
  // Without a text for the post, which a plugin could take for an empty one.
  expect(await press({ id: 'k2' })).toEqual({ note: expect.stringContaining('no longer') })
  expect(answer).toHaveBeenCalledOnce()
})

// Each of them would let somebody decide who may not, or answer another question.
it.each([
  ['somebody who may not', { sender: { id: 'ben' } }, account],
  ['another program', { sender: { id: 'noor', bot: true } }, account],
  ['another chat', { at: { chat: 'other', message: 'post-1' } }, account],
  ['another post', { at: { chat: 'room', message: 'post-2' } }, account],
  ['another thread', { at: { chat: 'room', message: 'post-1', thread: 't2' } }, account],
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
  expect(await first).toEqual({ note: expect.stringContaining('not confirmed') })
  expect(edit).not.toHaveBeenCalled()
  taken.resolve({ outcome: 'accepted' })
  await vi.advanceTimersByTimeAsync(0)
  expect(edit.mock.calls[0]![1]).toMatchObject({ text: expect.stringContaining('Coffee') })
})

it('keeps the buttons when Orca could not take the answer', async () => {
  const { answer, press } = await ask()
  answer.mockResolvedValueOnce({ outcome: 'unknown', reason: 'writer_failed' })
  expect(await press()).toEqual({ note: expect.stringContaining('Check in Orca') })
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
    { text: 'Tea or coffee?\n\n✓ Tea · Answered in Orca', buttons: [] }
  ])
  expect(say).toHaveBeenCalledOnce()
  expect(await press()).toMatchObject({ note: expect.stringContaining('no longer') })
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
  const [, , text, { buttons }] = say.mock.calls[0]!
  expect(text).toBe('```\nBash\n\nrm a <!-- and b --> for @maya\n```')
  expect(buttons).toMatchObject([
    { label: 'Allow', style: 'good' },
    { label: 'Deny', style: 'bad' }
  ])
  expect(await press({ id: 'k2', sender: { id: 'ben' } })).toEqual({ note: expect.any(String) })
  expect(answer).not.toHaveBeenCalled()
  expect(await press()).toMatchObject({ post: { text: expect.stringContaining('✓ Deny by Noor') } })
  expect(answer.mock.calls[0]!.slice(2, 4)).toEqual(['p1', { optionId: 'no' }])
})

it('names on the post what a button may cut, and leaves it to Orca without room for the buttons', async () => {
  const cut = `Always allow ${'x'.repeat(40)}`
  for (const [option, line] of [
    [{ label: cut }, cut],
    [{ label: 'Always', description: '*.log*' }, 'Always: *.log*']
  ] as const) {
    const prompt = { ...APPROVAL, options: [{ id: 'yes', ...option }] }
    const { say } = await ask(undefined, { prompt, longest: 200 })
    expect(say.mock.calls[0]![2]).toContain(`\n\n• ${line}\n\`\`\``)
  }
  const { say } = await ask(undefined, { prompt: APPROVAL, most: 1 })
  expect(say.mock.calls[0]![2]).toMatch(/\n```\n\nAnswer in Orca/)
  expect(say.mock.calls[0]![3].buttons).toBeUndefined()
})

it.each([
  ['is not all of what runs', { isPartial: true }],
  ['is too long for one post', { summary: `echo ${'x'.repeat(200)}; rm -rf .` }],
  ['was cut before', { summary: `rm -rf .${PROMPT_CUT_LINE}` }],
  [
    'has a choice that was cut',
    { options: [{ id: 'y', label: `A${journalTruncationMarker(9, '')}` }] }
  ],
  ['has a hidden sign', { summary: 'rm \u202etxt.a' }],
  ['has a sign that only joins letters', { summary: './deploy\u200d.sh' }],
  ['has a hidden sign on a button', { options: [{ id: 'y', label: 'A\u202ellow' }] }],
  ['has a sign that Orca itself uses', { tool: 'rm \ufdd0' }]
])('leaves an approval to Orca that %s, and says so in one line', async (_what, more) => {
  const { say } = await ask(undefined, { prompt: { ...APPROVAL, ...more }, longest: 200 })
  expect(say.mock.calls).toEqual([
    [
      ACCOUNT,
      PLACE,
      expect.stringMatching(/^This needs your approval.*\n\nAnswer in Orca/),
      expect.objectContaining({ asksIn: undefined, joins: true })
    ]
  ])
})

it('hides what Orca itself asks from a group, buttons too', async () => {
  const prompt = { ...DRINK, raisedBy: 'orca' }
  const { say } = await ask(undefined, { prompt })
  expect(say.mock.calls[0]!.slice(2)).toEqual(['Needs attention in Orca.', expect.anything()])
  expect(say.mock.calls[0]![3].buttons).toBeUndefined()
  const direct = await ask(undefined, { prompt, place: `${ACCOUNT}:room:direct` })
  expect(direct.say.mock.calls[0]![3].buttons).toHaveLength(2)
})

it('takes only a button that it sent, and none after the app refused them', async () => {
  const { answer, press, say } = await ask()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: as the questions made them.
  const [{ id }] = say.mock.calls[0]![3].buttons as [{ id: string }]
  const [token] = id.split('-')
  for (const button of [`${token}-`, `${id}-1`, `${token}-2`]) {
    expect(await press({ button, id: button })).toEqual({ note: expect.any(String) })
  }
  // Of one of before a restart Orca knows no words, so it leaves the post alone.
  expect(await press({ button: 'abc-1', id: 'old' })).toEqual({ note: expect.any(String) })
  expect(answer).not.toHaveBeenCalled()
  const refuses = await ask((buttons) =>
    buttons ? { kind: 'never', why: 'refused' } : { kind: 'done', id: 'post-1' }
  )
  expect(await refuses.press()).not.toHaveProperty('post')
  expect(refuses.answer).not.toHaveBeenCalled()
})

it('lets no late press speak over the one who was faster', async () => {
  const { answer, press, news, edit } = await ask()
  const taken = Promise.withResolvers<object>()
  answer.mockReturnValue(taken.promise)
  const late = press()
  news({ answered: true, answeredWith: 'Tea' })
  await vi.advanceTimersByTimeAsync(0)
  expect(edit).toHaveBeenCalledOnce()
  taken.resolve({ outcome: 'refused', reason: 'prompt_not_pending' })
  expect(await late).toEqual({ note: expect.stringContaining('no longer') })
})

it('gives nobody the answer to the press of somebody else, and forgets an account', async () => {
  const { press, presses } = await ask()
  await press()
  expect(await press({ sender: { id: 'maya' } })).toEqual({ note: expect.any(String) })
  expect(await press({ at: { chat: 'room', thread: 't1', message: 'post-2' } })).toEqual({
    note: expect.any(String)
  })
  presses.forget(ACCOUNT)
  expect(await press()).toMatchObject({ note: expect.stringContaining('no longer') })
})

it('looks again who presses when it had to wait for the post', async () => {
  for (const change of ['member', 'connection'] as const) {
    const sent = Promise.withResolvers<ChatSendResult>()
    const { press, bot, reconnect, answer } = await ask(() => sent.promise)
    const early = press({ sender: { id: 'maya' } })
    if (change === 'member') {
      bot.members = []
    } else {
      reconnect()
    }
    sent.resolve({ kind: 'done', id: 'post-1' })
    expect(await early).toEqual({ note: expect.any(String) })
    expect(answer).not.toHaveBeenCalled()
  }
})

it('stays within the limit of the app, however long the choice and the name are', async () => {
  const label = 'Always the same as the last time'
  const { press } = await ask(undefined, {
    prompt: { ...DRINK, options: [DRINK.options[0], { id: 'b', label }] }
  })
  const { post } = await press({ sender: { id: 'noor', name: 'Noor Lindgren of Acme' } })
  expect(post!.text!.length).toBeLessThanOrEqual(60)
  expect(post!.text).toContain('✓ Selected')
})

it('takes no press while the same question is answered in words', async () => {
  const { answer, press, type } = await ask()
  const taken = Promise.withResolvers<object>()
  answer.mockReturnValue(taken.promise)
  const typed = type('Tea')
  expect(await press()).toEqual({ note: expect.stringContaining('already') })
  taken.resolve({ outcome: 'accepted' })
  expect(await typed).toBe(true)
  expect(answer).toHaveBeenCalledOnce()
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
  expect(await slow).toEqual({ note: expect.stringContaining('not confirmed') })
  stop.mockRejectedValueOnce(new Error('gone'))
  expect(await press({ button, id: 'k3' })).toEqual({
    note: expect.stringContaining("Couldn't stop")
  })
  expect(answer).not.toHaveBeenCalled()
})

it('waits with an answer in words for a press on the same question', async () => {
  const { answer, press, type, say } = await ask(() => ({ kind: 'done', id: 'post-1', sentAt: 5 }))
  const taken = Promise.withResolvers<object>()
  answer.mockReturnValueOnce(taken.promise)
  const pressed = press()
  const later = { addressed: 'me', sentAt: 9 }
  const typed = [type('Tea'), type('1', later)]
  // What is no answer goes on to the assistant at once.
  expect(await type('What else is there?', { sentAt: 9 })).toBe(false)
  expect(answer).toHaveBeenCalledOnce()
  taken.resolve({ outcome: 'accepted' })
  expect(await pressed).toHaveProperty('post')
  expect(await Promise.all(typed)).toEqual([true, true])
  expect(answer).toHaveBeenCalledOnce()
  expect(say).toHaveBeenLastCalledWith(
    ACCOUNT,
    PLACE,
    expect.stringContaining('closed'),
    expect.anything()
  )
})

it('takes an answer in words after a press that did not count', async () => {
  const { answer, press, type } = await ask()
  answer.mockResolvedValueOnce({ outcome: 'refused', reason: 'agent_not_reachable' })
  const pressed = press()
  expect(await type('Tea')).toBe(true)
  expect(await pressed).toEqual({ note: expect.any(String) })
  expect(answer).toHaveBeenCalledTimes(2)
})

// Else a lone "1", or somebody who may not, could allow a command.
it('allows and denies in an app without buttons only by a reply to that very question', async () => {
  const world = await ask(undefined, { prompt: APPROVAL, most: 0, longest: 400 })
  const { questions, presses, answer, say } = world
  expect(say.mock.calls[0]![2]).toMatch(
    /1\. Allow\n2\. Deny\n\nReply to this message and mention me/
  )
  const typed = (text: string, more: object = {}, place = PLACE) =>
    questions.typed(place, {
      id: 'm1',
      chat: { id: 'room', kind: 'group' },
      sender: NOOR,
      addressed: 'me',
      text,
      forwarded: [],
      replyTo: { id: 'post-1' },
      ...more
    })
  expect(typed('1', { replyTo: undefined })).toBeNull()
  expect(typed('1', { replyTo: { id: 'post-2' } })).toBeNull()
  expect(typed('1', { chat: { id: 'other', kind: 'group' } })).toBeNull()
  expect(typed('1', {}, `${ACCOUNT}:room:thread/t2`)).toBeNull()
  expect(typed('yes, allow it')).toContain('none of the choices')
  expect(typed('1', { forwarded: [{ text: '1' }] })).toContain('Only your own words')
  const by = (text: string, sender = NOOR) => {
    const press = typed(text, { id: sender.id, sender })
    return press && typeof press !== 'string' ? presses.pressed(account, press) : undefined
  }
  await by('1', { id: 'ben', name: 'Ben' })
  expect(answer).not.toHaveBeenCalled()
  expect(await by('deny')).toMatchObject({ post: { text: expect.stringContaining('✓ Deny by') } })
  expect(answer.mock.calls[0]!.slice(2, 4)).toEqual(['p1', { optionId: 'no' }])
  expect(typed('1')).toBeNull()
  // The plugin does not say which post it was, so nothing replies to it.
  const nameless = await ask(() => ({ kind: 'done' }), { prompt: APPROVAL, most: 0, longest: 400 })
  const plain = { id: 'm2', chat: { id: 'room', kind: 'group' as const }, sender: NOOR }
  const lone = { ...plain, text: '1', addressed: 'me' as const, forwarded: [] }
  expect(nameless.questions.typed(PLACE, lone)).toBeNull()
  // Too long for one post: nobody decides on a part.
  const long = await ask(undefined, { prompt: APPROVAL, most: 0, longest: 120 })
  expect(long.say.mock.calls[0]![2]).toContain('Answer in Orca')
})
