import { randomUUID } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readFile } from 'node:fs/promises'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { JournalConnectorReplyFill } from '#shared/agent-session/journal/journal-connector-reply'
import type {
  ChatConnected,
  ChatOutgoing,
  ChatSendResult
} from '#shared/plugins/workers/plugin-chat-protocol'
import type { ConversationWatchListener } from '../../external-conversations/external-conversation-events'
import { makeFakeJournal } from '../../lark/__tests__/fake-reply-journal'
import type { ChatAppOwnerNotice } from './chat-app-answer-rows'
import { ChatAppOutbox } from './chat-app-outbox'
import { ChatAppQuestions } from './chat-app-questions'
import { ChatAppStateStore } from './chat-app-state-store'

const ID = 'acme.my-app/my-app/chat.example.com/scout'
const ACCOUNT = {
  id: ID,
  binding: 'binding-1',
  botId: 'bot-1',
  appName: 'My App',
  me: 'scout',
  owner: 'maya'
}
const HOUR = 60 * 60_000

let folder: string
let clock: number
let saved: ReturnType<typeof makeFakeJournal>
/** What the chat app was asked to post, and what it says to each. */
let asked: ChatOutgoing[]
let app: (message: ChatOutgoing) => ChatSendResult | Promise<ChatSendResult>
let told: ChatAppOwnerNotice[]
let quit: () => void

// A busy runner's slow disk needs more than the usual second for an answer in many posts.
vi.setConfig({ expect: { poll: { timeout: 5_000 } } })

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  folder = mkdtempSync(join(tmpdir(), 'orca-chat-outbox-'))
  clock = 1_800_000_000_000
  saved = makeFakeJournal()
  asked = []
  app = () => ({ kind: 'done' })
  told = []
  quit = () => undefined
})
afterEach(() => {
  quit()
  vi.unstubAllGlobals()
  vi.useRealTimers()
  rmSync(folder, { recursive: true, force: true })
})

/** Orca starting on this folder, with the account connected. */
function startOrca(max = 4_000, shows: Partial<ChatConnected['limits']['text']> = {}) {
  quit()
  const state = new ChatAppStateStore(join(folder, 'state.json'))
  const outbox = new ChatAppOutbox({
    state,
    bot: () => undefined,
    journal: async () => saved.journal,
    tellOwner: (notice) => told.push(notice),
    drained: async () => undefined,
    now: () => clock
  })
  quit = () => {
    outbox.close()
    state.close()
  }
  outbox.connected(ACCOUNT, {
    me: { id: 'scout' },
    server: 'chat.example.com',
    can: [],
    limits: { text: { max, countIn: 'characters', ...shows }, files: { maxBytes: 100 } },
    start: () => undefined,
    edit: async () => ({ kind: 'unknown' }),
    remove: async () => ({ kind: 'unknown' }),
    busy: async () => ({ kind: 'unknown' }),
    download: async () => ({ kind: 'unknown' }),
    history: async () => ({ kind: 'unknown' }),
    openDirect: async () => ({ kind: 'unknown' }),
    find: async () => ({ kind: 'unknown' }),
    isMember: async () => ({ kind: 'unknown' }),
    gone: new AbortController().signal,
    close: async () => undefined,
    send: async (message) => {
      asked.push(message)
      return app(message)
    }
  })
  return { outbox, state }
}

/** An answer that waits in the shared outbox. */
function owe(
  prose: string,
  { place = 'dm:direct', message = `m${saved.rows.length}`, ...more }: Record<string, string> = {},
  fill: Partial<JournalConnectorReplyFill & { filledAt: number }> = {}
): void {
  const deliveryId = `${place.split(':')[0]}/${message}`
  saved.rows.push({
    account: `plugin:${ID}`,
    deliveryId,
    conversation: { source: 'plugin', externalId: `${ID}:${place}` },
    sessionId: 'chat-1',
    epoch: 'epoch',
    messageId: message,
    queued: false,
    ...more,
    fill: { outcome: 'answered', answerDeliveryId: deliveryId, prose, filledAt: clock, ...fill }
  })
}
const texts = () => asked.map(({ text }) => text)
const codes = () => told.map(({ code }) => code)
const waiting = () => saved.rows.length
/** Three posts of at most 12 characters. */
const LONG = 'first part.\n\nsecond one.\n\nthird post.'
const PARTS = ['first part.', 'second one.', 'third post.']

it('does not repeat a post that nobody knows about, goes on, and names it to the owner', async () => {
  app = ({ text }) => ({ kind: text === PARTS[1] ? 'unknown' : 'done' })
  owe(LONG, { message: 'q1' })
  owe('later one', { message: 'q2' })
  startOrca(12)
  await expect.poll(waiting).toBe(0)
  expect(texts()).toEqual([...PARTS, 'later one'])
  expect(told).toMatchObject([{ code: 'answerUnsure', detail: PARTS[1] }])
})

/** The questions of a chat with one that is open. */
function openQuestion() {
  const conversation = { source: 'plugin', externalId: `${ID}:dm:direct` }
  const prompt = { kind: 'unsupported', promptId: 'p1', text: 'Which one?', byReply: true }
  const seam = {
    watch: (_target: unknown, listener: ConversationWatchListener) => {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only what a question reads of the event.
      listener({ kind: 'prompt', conversation, prompt } as never)
      return () => undefined
    },
    linkedChat: () => ({ sessionId: 'chat-1' })
  }
  const { outbox, state } = startOrca()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a question uses only these members.
  const deps = {
    seam: () => seam,
    host: () => ({}),
    outbox,
    state,
    working: { handle: () => undefined }
  } as never
  return { questions: new ChatAppQuestions(deps), outbox }
}

// Orca connects again after such a post, and then shows what is still to be answered.
it('asks a question once when nobody knows whether it arrived, and names it to the owner', async () => {
  app = () => ({ kind: 'unknown' })
  const { questions } = openQuestion()
  questions.watch()
  await expect.poll(() => asked.length).toBe(1)
  await new Promise((resolve) => setImmediate(resolve))
  questions.watch(true)
  await new Promise((resolve) => setImmediate(resolve))
  expect(asked).toHaveLength(1)
  expect(told).toMatchObject([{ code: 'answerUnsure', sessionId: 'chat-1' }])
  expect(told[0]!.detail).toContain('Which one?')
})

// The assistant waits for the answer, so nobody would see the question before Orca connects again.
it('shows a question again that the app had no time for', async () => {
  app = () =>
    asked.length === 1 ? { kind: 'later', afterMs: 1_000 } : { kind: 'done', id: 'card' }
  openQuestion().questions.watch()
  await expect.poll(() => asked.length, { timeout: 5_000 }).toBe(2)
  // The app may have it already, and knows it by its id.
  expect(asked[1]!.id).toBe(asked[0]!.id)
})

it('shows such a question also when Orca connected again meanwhile', async () => {
  app = () =>
    asked.length === 1 ? { kind: 'later', afterMs: 1_000 } : { kind: 'done', id: 'card' }
  const { questions, outbox } = openQuestion()
  questions.watch()
  await expect.poll(() => asked.length).toBe(1)
  outbox.connected(ACCOUNT, outbox.connectionOf(ID)!)
  questions.watch(true)
  await expect.poll(() => asked.length, { timeout: 5_000 }).toBe(2)
  expect(asked[1]!.id).toBe(asked[0]!.id)
})

// Orca tried it anew at each start, and hung again.
it.each([
  ['sends', 1, 'x'.repeat(60), []],
  ['gives up', 25, '', ['answerTooOld']]
])(
  '%s an answer that is hard to cut after a restart %i hours later',
  async (_does, hours, letters, said) => {
    owe(`\`\`\`\n|${'x'.repeat(60)}\n\`\`\``)
    app = () => ({ kind: 'later', afterMs: 60_000 })
    const { state } = startOrca(3)
    await expect.poll(() => asked.length).toBe(1)
    await state.saved()
    quit()
    clock += hours * HOUR
    app = () => ({ kind: 'done' })
    startOrca(3)
    await expect.poll(waiting).toBe(0)
    const after = asked.slice(1).map(({ text }) => text)
    expect(after.join('').replaceAll(/[^x]/g, '')).toBe(letters)
    expect(codes()).toEqual(said)
  }
)

// It ran without an end, and with it the whole of Orca.
it('ends with a line of a table right after a code block that does not fit', async () => {
  owe('~~~aaaaa\n|123456789')
  startOrca(8)
  await expect.poll(waiting).toBe(0)
  expect(asked.map(({ text }) => text).join('')).toContain('9')
})

it('does not call a question sent whose last post, with the buttons, did not go', async () => {
  const { outbox } = startOrca(12)
  app = () => {
    outbox.disconnected(ID)
    return { kind: 'done', id: 'p1' }
  }
  const buttons = [{ id: 'a', label: 'Yes' }]
  expect(await outbox.say(ID, `${ID}:dm:direct`, LONG, { buttons })).toMatchObject({
    kind: 'later'
  })
})

it('sends no part twice when Orca quits in the middle of a long answer', async () => {
  const hangs = Promise.withResolvers<ChatSendResult>()
  app = ({ text }) => (text === PARTS[1] ? hangs.promise : { kind: 'done' })
  owe(LONG)
  startOrca(12)
  await expect.poll(() => asked.length).toBe(2)
  quit()
  app = () => ({ kind: 'done' })
  startOrca(12)
  await expect.poll(waiting).toBe(0)
  expect(texts()).toEqual(PARTS)
  expect(told).toMatchObject([{ code: 'answerUnsure', detail: PARTS[1] }])
  hangs.resolve({ kind: 'done' })
})

it('goes on with the next part when Orca quits during a pause between two', async () => {
  app = ({ text }) => (text === PARTS[1] ? { kind: 'later', afterMs: 60_000 } : { kind: 'done' })
  owe(LONG)
  const { state } = startOrca(12)
  await expect.poll(() => asked.length).toBe(2)
  await expect.poll(() => vi.getTimerCount()).toBeGreaterThan(0)
  await state.saved()
  app = () => ({ kind: 'done' })
  // Until then it counts as one that may have arrived.
  await expect.poll(() => readFile(join(folder, 'state.json'), 'utf8')).not.toMatch(/tried/)
  startOrca(12)
  await expect.poll(waiting).toBe(0)
  expect(texts()).toEqual([PARTS[0], PARTS[1], PARTS[1], PARTS[2]])
  // The same post keeps its id, so that the app can tell a repeated one.
  expect(asked[2]!.id).toBe(asked[1]!.id)
})

it('does not send an answer again that was read once more while it was on its way', async () => {
  const arrives = Promise.withResolvers<ChatSendResult>()
  const slowRead = Promise.withResolvers<void>()
  const { readOwed } = saved.journal
  let reads = 0
  vi.spyOn(saved.journal, 'readOwed').mockImplementation(async (...where) => {
    const page = [...(await readOwed(...where))]
    await (++reads > 1 ? slowRead.promise : undefined)
    return page
  })
  app = () => arrives.promise
  owe('hello')
  const { outbox } = startOrca()
  await expect.poll(texts).toEqual(['hello'])
  outbox.repliesFilled()
  await expect
    .poll(() => reads, { timeout: 200 })
    .toBe(2)
    .catch(() => undefined)
  arrives.resolve({ kind: 'done' })
  await expect.poll(waiting).toBe(0)
  slowRead.resolve()
  await expect(expect.poll(() => asked.length, { timeout: 300 }).toBe(2)).rejects.toThrow()
})

it('keeps the thread that the app opens in a chat of two for that one answer', async () => {
  app = ({ text }) => ({ kind: 'done', ...(text === PARTS[0] ? { thread: 't1' } : {}) })
  owe(LONG, { message: 'q1' })
  owe('later one', { message: 'q2' })
  startOrca(12)
  await expect.poll(waiting).toBe(0)
  expect(asked.map(({ thread }) => thread)).toEqual([undefined, 't1', 't1', undefined])
})

it('keeps a long answer together when the app names a thread that only a reply would open', async () => {
  app = ({ id }) => ({ kind: 'done', id, thread: id })
  owe(LONG)
  owe(LONG, { place: 'room:reply/q1', message: 'q1' })
  startOrca(12)
  await expect.poll(waiting).toBe(0)
  expect(asked.map(({ thread }) => thread)).toEqual(Array(6).fill(undefined))
})

it('posts every part in the chat itself when the question was deleted meanwhile', async () => {
  app = ({ thread, replyTo, text }) =>
    thread || replyTo
      ? { kind: 'never', why: 'gone' }
      : { kind: text === PARTS[0] ? 'unknown' : 'done' }
  owe(LONG, { place: 'room:reply/q1', message: 'q1' })
  owe('later one', { place: 'room:thread/t1', message: 'q2' })
  startOrca(12)
  await expect.poll(waiting).toBe(0)
  const posted = asked.filter(({ thread, replyTo }) => !thread && !replyTo)
  expect(posted.map(({ text }) => text).toSorted()).toEqual([...PARTS, 'later one'].toSorted())
  // Only the first post of each answer tries the question.
  expect(asked).toHaveLength(6)
  expect(told).toMatchObject([{ code: 'answerUnsure', detail: PARTS[0] }])
})

it('rings nobody with a name in an answer, and leaves code and addresses as they are', async () => {
  const kept = 'see `@here`, a@example.com and [maya](https://example.com/@maya)'
  owe(`Thanks @ben and @<b>all</b>, ${kept}, https://example.com/@ben\n\n<div>\n@all\n</div>`)
  startOrca()
  await expect.poll(waiting).toBe(0)
  const quiet = '@\u200b'
  const [first, block] = texts()[0]!.split(/\n+/)
  expect(first).toBe(`Thanks ${quiet}ben and ${quiet}all, ${kept}, https://example.com/@ben`)
  expect(block).toBe(`${quiet}all`)
})

it('rings only a person who was seen in this chat, and only in the words of the assistant', async () => {
  const { state } = startOrca()
  state.met(ID, { id: 'u:1', name: 'Maya Lind' }, 'dm')
  state.met(ID, { id: 'u2', name: 'Ben' }, 'elsewhere')
  const maya = '<@person:u%3A1|Maya>'
  const prose = [
    `${maya}, see <@person:u2|Ben>, <@person:all|all>, ![@all](person:u:1) and [@all](https://example.com/@a)`,
    `\`${maya}\` [${maya}](https://example.com/a)`,
    `> ${maya}`,
    `| ${maya} | Who |\n| --- | --- |\n| 1 | ${maya.replace('|', '\\|')} |`
  ].join('\n\n')
  owe(prose)
  await expect.poll(waiting).toBe(0)
  const again = startOrca(4_000, { mentions: true, rich: ['tables'] })
  await again.state.ready()
  owe(prose, { message: 'second' })
  await expect.poll(waiting).toBe(0)
  await again.outbox.say(ID, `${ID}:dm:direct`, `Skipped ${maya}.pdf`)
  const quiet = '@\u200b'
  expect(asked[1]!.text.split('\n\n')).toEqual([
    `@Maya Lind, see ${quiet}Ben, ${quiet}all, ${quiet}all and [${quiet}all](https://example.com/@a)`,
    `\`${maya}\` [${quiet}Maya](https://example.com/a)`,
    `> ${quiet}Maya`,
    '| @Maya Lind | Who |\n| --- | --- |\n| 1 | @Maya Lind |'
  ])
  const at = (from: number) => asked[1]!.text.indexOf('@Maya Lind', from)
  const second = at(1)
  expect(asked[1]!.tags).toEqual(
    [0, second, at(second + 1)].map((offset) => ({ offset, length: 10, person: 'u:1' }))
  )
  expect([asked[0]!.tags, asked[2]!.tags]).toEqual([undefined, undefined])
  expect(asked[2]!.text).toBe(`Skipped ${quiet}Maya.pdf`)
})

it('takes no sign of its own from a text, and counts only what people see of a tag', async () => {
  const id = 'u'.repeat(100)
  const forged = `<!-- \uFDD1${id}\uFDD2@Maya\uFDD3 -->`
  const { outbox, state } = startOrca(56, { mentions: true })
  state.met(ID, { id, name: 'Maya' }, 'dm')
  owe(forged)
  owe(`Now <@person:${id}> and <@person:${id}> have it, and the rest of us can go home.`)
  await expect.poll(waiting).toBe(0)
  expect(asked.map(({ tags }) => tags?.length)).toEqual([
    undefined,
    undefined,
    undefined,
    2,
    undefined
  ])
  expect(texts().slice(-2)).toEqual([
    'Now @Maya and @Maya have it, and the rest of us can go',
    'home.'
  ])

  state.met(ID, { id: 'u2', name: 'N'.repeat(70) }, 'dm')
  owe(`<@person:u2> and <@person:${id}>`, { message: 'wide' })
  outbox.repliesFilled()
  await expect.poll(waiting).toBe(0)
  expect(asked.at(-1)!.tags).toHaveLength(1)

  app = () => ({ kind: 'later', afterMs: 1_000 })
  owe(`for <@person:${id}>`, { message: 'late' })
  outbox.repliesFilled()
  await expect.poll(texts).toContain('for @Maya')
  await state.saved()
  app = () => ({ kind: 'done' })
  startOrca(60)
  await expect.poll(waiting).toBe(0)
  expect(asked.at(-1)).toMatchObject({ text: 'for @\u200bMaya' })
  expect(asked.at(-1)).not.toHaveProperty('tags')
})

it('keeps tables and headings for an app that shows them, and cuts a table between two rows', async () => {
  startOrca(100, { rich: ['tables', 'headings'] })
  const long = 'reads all of the old notes again and writes down what is new'
  owe(`Who|Does\n:-|-:\nBo|x\nMaya|${long}\nNoor|a \\| b<br>c\n\nPlan\n===`)
  await expect.poll(waiting).toBe(0)
  const head = '| Who | Does |\n| :-- | --: |'
  expect(texts()).toEqual([
    `${head}\n| Bo | x |`,
    `${head}\n| Maya | ${long} |`,
    `${head}\n| Noor | a \\| b c |\n\n# Plan`
  ])
})

it('repeats the head of a table without its tags, and writes out a row that is too long for it', async () => {
  const { outbox, state } = startOrca(80, { rich: ['tables'], mentions: true })
  state.met(ID, { id: 'u1', name: 'Maya' }, 'dm')
  const long = 'reads all of the old notes and writes down more'
  owe(`<@person:u1>|Does\n-|-\nZoe|x\nBo|${long}\nBen|rests\nNoor|sings and plays the piano`)
  await expect.poll(waiting).toBe(0)
  const head = '| @\u200bMaya | Does |\n| --- | --- |'
  expect(texts()).toEqual([
    '| @Maya | Does |\n| --- | --- |\n| Zoe | x |',
    `- @\u200bMaya: Bo\n  Does: ${long}`,
    `${head}\n| Ben | rests |`,
    `${head}\n| Noor | sings and plays the piano |`
  ])
  expect(asked.map(({ tags }) => tags?.length)).toEqual([1, undefined, undefined, undefined])

  owe(`<@person:u1>|Does\n-|-\nBo|${long}\nBen|rests`, { message: 'b' })
  outbox.repliesFilled()
  await expect.poll(waiting).toBe(0)
  expect(asked.slice(4).map(({ tags }) => tags?.length)).toEqual([1, undefined])
})

it('knows that a post did not go which still waited for another one of the chat', async () => {
  app = () => new Promise(() => undefined)
  owe('one', { place: 'room:thread/t1', message: 'q1' })
  owe('two', { place: 'room:thread/t2', message: 'q2' })
  const { state } = startOrca()
  await expect.poll(texts).toEqual(['one'])
  await state.saved()
  quit()
  app = () => ({ kind: 'done' })
  startOrca()
  await expect.poll(waiting).toBe(0)
  expect(texts()).toEqual(['one', 'two'])
  expect(told).toMatchObject([{ code: 'answerUnsure', detail: 'one' }])
})

it('does not send what became too old while it waited for another post of the chat', async () => {
  const arrives = Promise.withResolvers<ChatSendResult>()
  app = () => arrives.promise
  owe('one', { place: 'room:thread/t1', message: 'q1' })
  owe('two', { place: 'room:thread/t2', message: 'q2' })
  startOrca()
  await expect.poll(texts).toEqual(['one'])
  clock += 25 * HOUR
  arrives.resolve({ kind: 'done' })
  await expect.poll(waiting).toBe(0)
  expect(texts()).toEqual(['one'])
  expect(codes()).toEqual(['answerTooOld'])
})

it('tells of two answers in a row, each on its own', async () => {
  app = ({ text }) => (text === 'first' ? { kind: 'never', why: 'refused' } : { kind: 'unknown' })
  owe('first', { message: 'q1' })
  owe('second', { message: 'q2' })
  startOrca()
  await expect.poll(waiting).toBe(0)
  expect(codes()).toEqual(['answerRefused', 'answerUnsure'])
  // The same key twice within five seconds shows only the first notice.
  expect(new Set(told.map(({ about }) => about)).size).toBe(2)
})

it('gives up an answer that the app refuses, with its reason, and goes on', async () => {
  app = ({ text }) =>
    text === PARTS[1]
      ? { kind: 'never', why: 'refused', text: 'You may not post here.' }
      : { kind: 'done' }
  owe(LONG, { message: 'q1' })
  owe('next', { message: 'q2' })
  startOrca(12)
  await expect.poll(waiting).toBe(0)
  expect(texts()).toEqual([PARTS[0], PARTS[1], 'next'])
  expect(told).toMatchObject([{ code: 'answerRefused', detail: 'You may not post here.' }])
})

it('waits as long as the app asks, tells the owner after an hour and stops after a day', async () => {
  let afterMs = 50 * 60_000
  app = () => ({ kind: 'later', afterMs })
  owe('first', { message: 'q1' })
  owe('second', { message: 'q2' })
  const { outbox } = startOrca()
  const passes = async (ms: number) => {
    clock += ms
    await vi.advanceTimersByTimeAsync(ms)
  }
  // Not `expect.poll`: it moves the fake clock, and the pause would end too early.
  while (vi.getTimerCount() === 0) {
    await new Promise((resolve) => setImmediate(resolve))
  }
  outbox.repliesFilled()
  await passes(afterMs - 1)
  expect(vi.getTimerCount()).toBe(1)
  expect(texts()).toEqual(['first'])
  expect(told).toEqual([])
  await passes(1)
  await expect.poll(texts).toEqual(['first', 'first'])
  await expect.poll(codes).toEqual(['answerLate'])
  await expect.poll(() => vi.getTimerCount()).toBe(1)
  afterMs = 30 * HOUR
  await passes(50 * 60_000)
  await expect.poll(texts).toEqual(['first', 'first', 'first'])
  await expect.poll(() => vi.getTimerCount()).toBe(1)
  await passes(24 * HOUR)
  await expect.poll(waiting).toBe(0)
  expect(asked).toHaveLength(3)
  expect(codes()).toEqual(['answerLate', 'answerTooOld', 'answerTooOld'])
})

it('sends in one thread while another one waits, and one post at a time in a chat', async () => {
  let open = 0
  let most = 0
  app = async ({ thread }) => {
    most = Math.max(most, ++open)
    for (let turn = 0; turn < 200; turn += 1) {
      await new Promise((resolve) => setImmediate(resolve))
    }
    open -= 1
    return thread === 't1' ? { kind: 'later', afterMs: HOUR / 2 } : { kind: 'done' }
  }
  owe('one', { place: 'room:thread/t1', message: 'q1' })
  owe('two', { place: 'room:thread/t2', message: 'q2' })
  owe('two more', { place: 'room:thread/t2', message: 'q3' })
  startOrca()
  await expect.poll(waiting).toBe(1)
  expect(asked.filter(({ thread }) => thread === 't2')).toMatchObject([
    { text: 'two', replyTo: 'q2' },
    { text: 'two more', replyTo: 'q3' }
  ])
  expect(saved.rows[0]).toMatchObject({ messageId: 'q1' })
  expect(most).toBe(1)
})

it('leaves out what is older than a day or of an earlier connection', async () => {
  owe('of last week', { message: 'q1' }, { filledAt: clock - 7 * 24 * HOUR })
  owe('of an account signed out since', { message: 'q2', bindingId: 'binding-0' })
  owe('of today', { message: 'q3', bindingId: 'binding-1' }, { filledAt: clock - HOUR })
  startOrca()
  await expect.poll(waiting).toBe(0)
  expect(texts()).toEqual(['of today'])
  expect(codes()).toEqual(['answerTooOld'])
})

it('cuts a post again that is too long in the format of the app', async () => {
  app = ({ text }) =>
    text.length > 12 ? { kind: 'never', why: 'too-long' } : { kind: 'done', id: text }
  owe(LONG)
  startOrca()
  await expect.poll(waiting).toBe(0)
  const sent = asked.filter(({ text }) => text.length <= 12)
  expect(sent.map(({ text }) => text).join(' ')).toBe(PARTS.join(' '))
  expect(new Set(asked.map(({ id }) => id)).size).toBe(asked.length)
  expect(told).toEqual([])
})

it('tells of a post that nobody knows about also when that cannot be written down', async () => {
  app = () => ({ kind: 'unknown' })
  owe('hello')
  const { state } = startOrca()
  const { saved: write } = state
  vi.spyOn(state, 'saved').mockImplementation(async () => {
    if (asked.length > 0) {
      throw new Error('the disk is full')
    }
    await write.call(state)
  })
  await expect.poll(codes).toEqual(['answerUnsure'])
  expect(texts()).toEqual(['hello'])
})

it('sends nothing before it is written down that it goes', async () => {
  owe('hello')
  const { state } = startOrca()
  const write = vi.spyOn(state, 'saved').mockRejectedValue(new Error('the disk is full'))
  await expect.poll(() => vi.getTimerCount()).toBeGreaterThan(0)
  expect(asked).toEqual([])
  write.mockRestore()
  await vi.advanceTimersByTimeAsync(15_000)
  await expect.poll(waiting).toBe(0)
  expect(texts()).toEqual(['hello'])
})

/** As `orca bot reply --file` does it, with the switch on. */
async function reply(
  outbox: ChatAppOutbox,
  names: string[],
  text?: string,
  id: string = randomUUID(),
  place = 'room:thread/t1'
) {
  const files = names.map((name) => ({ name, path: join(folder, name) }))
  files.forEach(({ name, path }) => writeFileSync(path, name === 'big' ? 'x'.repeat(101) : 'x'))
  const key = { source: 'plugin' as const, externalId: `${ID}:${place}` }
  vi.stubGlobal('ORCA_CHAT_APP_PLUGINS', 'main')
  vi.resetModules()
  const { sendLocalFiles } = await import('../../local-connectors/outbound-files')
  return sendLocalFiles({
    runtime: { parts: { bots: { chatAppHostLifecycle: outbox } } },
    journal: saved.journal,
    paneKey: 'pane-1',
    replyId: id,
    target: { key, turnId: 1 },
    text,
    files
  })
}

it('posts files after the words that wait, and none before words that have to wait longer', async () => {
  const { outbox } = startOrca()
  owe('look at this', { place: 'room:thread/t1', message: 'q1' })
  await reply(outbox, ['a.png', 'b.pdf'])
  expect(asked.map(({ text, files }) => files?.[0]?.name ?? text)).toEqual([
    'look at this',
    'a.png',
    'b.pdf'
  ])
  expect(asked.map(({ thread }) => thread)).toEqual(['t1', 't1', 't1'])
  app = () => ({ kind: 'later', afterMs: 60_000 })
  owe('and this', { place: 'room:thread/t1', message: 'q2' })
  await expect(reply(outbox, ['c.png'])).rejects.toThrow('nothing was posted')
  expect(asked.filter(({ files }) => files)).toHaveLength(2)
})

it('sends no file after words that did not arrive, and none again for the same reply', async () => {
  const { outbox } = startOrca()
  clock = Date.now()
  app = ({ text }) => (text ? { kind: 'never', why: 'refused', text: 'No.' } : { kind: 'done' })
  const refused = 'My App refused the text: No. Not sent: a, b.'
  await expect(reply(outbox, ['a', 'b'], 'only for you')).rejects.toThrow(refused)
  app = ({ text }) => (text ? { kind: 'unknown' } : { kind: 'done' })
  await expect(reply(outbox, ['a'], 'only for me')).rejects.toThrow('text may have been sent')
  expect(asked.filter(({ files }) => files)).toEqual([])
  app = ({ text }) => ({ kind: 'done', ...(text ? { thread: 'opened' } : {}) })
  await reply(outbox, ['a'], 'for us', 'same', 'dm:direct')
  expect(asked.at(-1)).toMatchObject({ files: [{ name: 'a' }], thread: 'opened' })
  asked = []
  await Promise.all([
    reply(outbox, ['a'], undefined, 'same'),
    reply(outbox, ['a'], undefined, 'same')
  ])
  await reply(outbox, ['a'], undefined, 'same')
  expect(asked.filter(({ files }) => files)).toHaveLength(1)
})

it('answers other chats during an upload, and starts no file that would outlast the command', async () => {
  const { outbox } = startOrca()
  const upload = Promise.withResolvers<ChatSendResult>()
  app = ({ files }) => (files ? upload.promise : { kind: 'done' })
  const sent = reply(outbox, ['a', 'b', 'c'])
  await expect.poll(() => asked).toHaveLength(1)
  const read = vi.spyOn(saved.journal, 'readOwed')
  owe('here', { place: 'room:thread/t1', message: 'q1' })
  outbox.repliesFilled()
  await expect.poll(() => read.mock.calls).not.toEqual([])
  owe('there', { place: 'other:thread/t2', message: 'q2' })
  outbox.repliesFilled()
  await expect.poll(texts).toEqual(['', 'there'])
  owe('here too', { place: 'room:thread/t1', message: 'q3' })
  outbox.repliesFilled()
  clock += 8 * 60_000
  upload.resolve({ kind: 'done' })
  const slow = 'took too long, so b was not sent. Already posted: a; send only the rest: b, c.'
  await expect(sent).rejects.toThrow(slow)
  await expect.poll(texts).toEqual(['', 'there', 'here', 'here too'])
})

it('gives up a file that waits too long, and tries none again when its time is over', async () => {
  const { outbox } = startOrca()
  const first = Promise.withResolvers<ChatSendResult>()
  app = () => first.promise
  const goes = reply(outbox, ['a'])
  await expect.poll(() => asked).toHaveLength(1)
  const waits = expect(reply(outbox, ['b'])).rejects.toThrow('took too long, so b was not sent')
  let isOver = false
  void waits.then(() => (isOver = true))
  await expect
    .poll(async () => {
      await vi.advanceTimersByTimeAsync(60_000)
      return isOver
    })
    .toBe(true)
  await waits
  clock += 8 * 60_000
  first.resolve({ kind: 'never', why: 'gone' })
  await expect(goes).rejects.toThrow('took too long, so a was not sent')
  expect(asked).toHaveLength(1)
})

// Else the assistant sends what is there already again, or never the rest.
it('says which files are there when one of them fails, and sends none that is too big', async () => {
  const { outbox } = startOrca()
  app = ({ files }) =>
    files?.[0]?.name === 'b'
      ? { kind: 'never', why: 'refused', text: 'No such type' }
      : { kind: 'done' }
  const refused = 'My App refused b: No such type. Already posted: a; send only the rest: b, c.'
  await expect(reply(outbox, ['a', 'b', 'c'])).rejects.toThrow(refused)
  expect(asked).toHaveLength(2)
  app = () => ({ kind: 'unknown' })
  await expect(reply(outbox, ['d', 'e'])).rejects.toThrow('may have been sent')
  expect(asked).toHaveLength(3)
  await expect(reply(outbox, ['f', 'big'])).rejects.toThrow('Nothing was posted')
  expect(asked).toHaveLength(3)
})

// The app says so as the answer to a post.
it('sends every kind of post to the new id, without numbers that mean another message there', async () => {
  const { outbox, state } = startOrca()
  state.isGroup(ID, { id: 'room', kind: 'group' })
  app = ({ chat }) => {
    if (chat === 'room') {
      state.moved(ID, 'room', 'big')
      return { kind: 'moved', to: 'big' }
    }
    return { kind: 'done', id: '7' }
  }
  const chain = `${ID}:room:reply/5`
  owe('hello', { place: 'room:reply/5', message: '6' })
  outbox.repliesFilled()
  await expect.poll(waiting).toBe(0)
  const id = asked[0]!.id
  expect(asked).toEqual([
    { id, chat: 'room', text: 'hello', replyTo: '6' },
    { id, chat: 'big', text: 'hello' }
  ])
  // Whoever answers that post goes on in the same conversation.
  expect(state.chainOf(ID, 'big', '7')).toBe(chain)
  asked = []
  const replyTo = { chat: 'room', message: '6' }
  await outbox.say(ID, chain, 'Which one?', { replyTo })
  await outbox.working(ID, chain, 'Working', replyTo)
  await reply(outbox, ['a.png'], undefined, undefined, 'room:reply/5')
  await outbox.say(ID, `${ID}:room:thread/t1`, 'in the topic', { replyTo })
  expect(asked.map(({ chat, replyTo, thread }) => [chat, replyTo, thread])).toEqual([
    ['big', undefined, undefined],
    ['big', undefined, undefined],
    ['big', undefined, undefined],
    ['big', undefined, 't1']
  ])
})

it('says that a post was refused when the chat became one that is not the same', async () => {
  const { outbox, state } = startOrca()
  state.isGroup(ID, { id: 'room', kind: 'group' })
  app = () => ({ kind: 'moved', to: 'known' })
  await expect(outbox.say(ID, `${ID}:room:thread/t1`, 'secret')).resolves.toMatchObject({
    kind: 'never'
  })
  expect(asked.map(({ chat }) => chat)).toEqual(['room'])
  // Nor does a chat of two ever become a group.
  expect(state.moved(ID, 'dm', 'other')).toBe(false)
})

it('goes on in the same conversation when its topic is gone', async () => {
  const { outbox, state } = startOrca(12)
  const topic = 'room:thread/t1'
  app = ({ thread }) =>
    thread ? { kind: 'never', why: 'gone' } : { kind: 'done', id: `p${asked.length}` }
  owe('first part.\n\nsecond one.', { place: topic, message: 'q1' })
  outbox.repliesFilled()
  await expect.poll(waiting).toBe(0)
  await reply(outbox, ['a.png'], undefined, undefined, topic)
  const arrived = asked.flatMap(({ thread }, index) => (thread ? [] : [`p${index + 1}`]))
  expect(arrived).toHaveLength(3)
  for (const post of arrived) {
    expect(state.chainOf(ID, 'room', post)).toBe(`${ID}:${topic}`)
  }
})

it('moves nothing into a chat of two that an older file does not name as one', async () => {
  const of = {
    seen: [],
    chained: [],
    people: [],
    groups: ['room'],
    last: [['dm', { message: 'd1' }]]
  }
  writeFileSync(join(folder, 'state.json'), JSON.stringify({ version: 1, accounts: { [ID]: of } }))
  const { state } = startOrca()
  await state.ready()
  expect(state.moved(ID, 'room', 'dm')).toBe(false)
  expect(state.moved(ID, 'room', 'room:2')).toBe(true)
})

it('gives up on a post whose group moves without end', async () => {
  const { outbox, state } = startOrca()
  state.isGroup(ID, { id: 'room', kind: 'group' })
  app = ({ chat }) => {
    const to = `${chat}+`
    state.moved(ID, chat, to)
    return { kind: 'moved', to }
  }
  await expect(outbox.say(ID, `${ID}:room:thread/t1`, 'hello')).resolves.toMatchObject({
    kind: 'never'
  })
  expect(asked).toHaveLength(21)
  await outbox.say(ID, `${ID}:room:thread/t1`, 'again')
  expect(asked).toHaveLength(22)
})
