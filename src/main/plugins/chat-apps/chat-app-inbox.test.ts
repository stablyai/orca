import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Bot } from '#shared/bot-types'
import { ensureAgentSessionAttachmentClaimTables } from '../../native-chat/agent-session-attachments/agent-session-attachment-claims'
import { migrateJournalDomainSchema } from '../../native-chat/agent-session-journal/database/journal-domain-schema'
import Database from '../../sqlite/sync-database'
import type { AgentSessionAwaitedQuestion } from '#shared/agent-session/agent-session-wire'
import type { JournalConnectorReplyRow } from '#shared/agent-session/journal/journal-connector-reply'
import type { ChatIncoming } from '#shared/plugins/workers/plugin-chat-protocol'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { makeTestBot } from '../../bots/core/bot.test-fixture'
import type { ConversationWatchListener } from '../../external-conversations/external-conversation-events'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type { InstalledChatAppHost } from './chat-app-host-install'
import { APP, chatAppTestWorld, NOW } from './chat-app-accounts.test-fixture'
import {
  answerAllInTestChat,
  groupMessage,
  testAnswer,
  testChats,
  testFolders,
  testReplies,
  type TestChatMessage,
  type TestFolder
} from './chat-app-chats.test-fixture'

const FOLDER = 'folder-scout'
const ACCOUNT = 'acme.my-app/my-app/chat.example.com/scout'
const MAYA = { id: 'maya', name: 'Maya' }
const BEN = { id: 'ben', name: 'Ben' }
const OWNER = { id: 'noor', name: 'Noor' }

const world = chatAppTestWorld()

/** What stays on the disk of the computer when Orca quits: its chats, links and receipts. */
let db: OrchestrationDb
let chats: InstanceType<typeof Database>
let folder: TestFolder
let bot: Bot
let taken: TestChatMessage[]
/** What Orca still has to send. */
let owed: JournalConnectorReplyRow[]
/** Runs when a chat is handed a message; `save` writes it into the chat. */
let onSend: (save: () => void) => Promise<void> | void
/** What the assistant asks while it works on, by its chat. */
let asking: Record<string, AgentSessionAwaitedQuestion>

const member = ({ id, name }: typeof MAYA) =>
  ({ id, name, source: 'plugin', workspaceId: ACCOUNT }) as const

beforeEach(() => {
  db = new OrchestrationDb(':memory:')
  chats = new Database(':memory:')
  migrateJournalDomainSchema(chats)
  ensureAgentSessionAttachmentClaimTables(chats)
  folder = { id: FOLDER }
  bot = makeTestBot({ id: 'bot-1', folderWorkspaceId: FOLDER, members: [member(MAYA)] })
  taken = []
  owed = []
  onSend = (save) => save()
  asking = {}
})
afterEach(() => {
  chats.close()
  db.close()
})

/** `claimedBy`: who sends the pair code after the first connect. */
async function startOrca(claimedBy: typeof OWNER | null = OWNER, connects = true) {
  await world.setTestSecrets()
  const tries = world.plugin.tries.length
  const { bindChatAppPlugins } = await import('./chat-app-plugin-slot')
  const { installChatAppHost } = await import('./chat-app-host-install')
  const { chatAppStatePath } = await import('./chat-app-state-store')
  const { ExternalConversationSeam } =
    await import('../../external-conversations/external-conversation-seam')
  const { quietSeamDeps } =
    await import('../../external-conversations/external-conversation-seam-deps.test-fixture')
  const { DeliveryReceipts } =
    await import('../../external-conversations/external-conversation-delivery-receipts')
  bindChatAppPlugins(world.plugin.service)
  const { chat, conversations } = testChats({
    database: chats,
    folder: world.folder,
    workspaceId: folderWorkspaceKey(FOLDER),
    taken,
    asking,
    onSend: (save) => onSend(save)
  })
  const seam = new ExternalConversationSeam(
    quietSeamDeps({
      store: testFolders(
        () => folder,
        (next) => (folder = next)
      ),
      receipts: new DeliveryReceipts(() => db),
      chatHost: () => chat
    })
  )
  const journal = testReplies(
    chats,
    () => owed,
    (next) => (owed = next)
  )
  const host = (installed = installChatAppHost({
    userDataPath: world.folder,
    deps: {
      botExists: () => true,
      botBeingDeleted: () => false,
      listAccounts: async () => undefined,
      bot: () => bot,
      seam: () => seam,
      host: () => conversations,
      journal: async () => journal,
      tellOwner: () => undefined
    }
  }))
  const started = await host.ensureStarted()
  if (started.status !== 'ready') {
    throw new Error(started.status)
  }
  world.quitOrca = async () => {
    host.stop()
    seam.dispose('connectors_disabled')
  }
  const state = chatAppStatePath(world.folder)
  const saved = started.host.list().length > 0
  if (!connects) {
    return { host, keeper: started.host, state }
  }
  if (!saved) {
    const input = { ...APP, botId: 'bot-1', login: { token: 'first' } }
    const claim = await started.host.connectListed(input)
    if (claim.status === 'pending' && claimedBy) {
      await dm({ id: 'claim', sender: claimedBy, text: claim.code })
      await expect.poll(() => world.plugin.posts.length).toBe(1)
      world.plugin.posts = []
    }
  }
  await world.passed(0)
  await expect.poll(() => world.plugin.tries.length).toBeGreaterThan(tries)
  return { host, keeper: started.host, state }
}

let installed: InstalledChatAppHost
let ids = 0
const write = (message: Partial<ChatIncoming> = {}) =>
  world.plugin.last.input.listener.received(groupMessage(`m${++ids}`, message))
const dm = (message: Partial<ChatIncoming> = {}) =>
  write({ chat: { id: 'dm', kind: 'direct' }, addressed: 'nobody', ...message })

// Else whoever finds the assistant first could ask it to work on the owner's computer.
it('answers nobody until the pair code comes in a direct message, and then its sender', async () => {
  const { keeper } = await startOrca(null)
  const claim = () => keeper.claimState('bot-1', ACCOUNT)
  const first = claim()
  // Whoever saw the code of the login before must not become the owner of this one.
  const other = { ...APP, botId: 'bot-1', login: { token: 'other' } }
  const pending = await keeper.connectListed(other, ACCOUNT)
  if (first?.status !== 'pending' || pending.status !== 'pending') {
    throw new Error('it has an owner already')
  }
  expect(pending.code).not.toBe(first.code)
  const { code } = pending
  await dm({ text: 'what broke?' })
  await dm({ text: code === 'pair 000000' ? 'pair 000001' : 'pair 000000', sender: BEN })
  await write({ text: code, sender: BEN })
  await dm({ text: '', forwarded: [{ text: code }], sender: BEN })
  await dm({ text: code, sender: { ...BEN, bot: true } })
  expect(claim()).toEqual(pending)
  await dm({ text: code, sender: OWNER })
  expect(claim()).toEqual({ status: 'claimed', accountId: ACCOUNT, owner: OWNER })
  expect(taken).toEqual([])
  await expect
    .poll(() => world.plugin.posts)
    .toMatchObject([{ text: expect.stringContaining('Hi Noor!') }])
  bot = { ...bot, members: [] }
  await dm({ text: 'hello', sender: BEN })
  await dm({ text: 'hello', sender: OWNER })
  expect(taken).toHaveLength(1)

  // A new login of the same account keeps its owner, and so does a restart.
  const input = { ...APP, botId: 'bot-1', login: { token: 'second' } }
  expect(await keeper.connectListed(input, ACCOUNT)).toMatchObject({ status: 'claimed' })
  await world.quitOrca()
  await startOrca()
  await dm({ text: 'again', sender: OWNER })
  expect(taken).toHaveLength(2)
})

it('answers a message once, also when it comes again after a restart', async () => {
  await startOrca()
  await write({ id: 'q1' })
  await write({ id: 'q1' })
  await write({ id: 'q2', sender: BEN })
  await world.quitOrca()
  // Ben may ask from now on, but not with what he wrote before.
  bot = { ...bot, members: [member(MAYA), member(BEN)] }
  await startOrca()
  await write({ id: 'q1' })
  await write({ id: 'q2', sender: BEN })
  expect(taken).toHaveLength(1)
  await write({ id: 'q3', sender: BEN })
  expect(taken).toHaveLength(2)
})

it.each(['not saved', 'saved', 'saved as its first', 'saved and answered'])(
  'takes a message once when Orca is killed and the chat has it %s',
  async (when) => {
    await startOrca()
    if (when !== 'saved as its first') {
      await dm({ id: 'q1' })
    }
    const others = taken.length
    const begun = Promise.withResolvers<void>()
    onSend = async (save) => {
      if (when !== 'not saved') {
        save()
      }
      begun.resolve()
      await new Promise(() => undefined)
    }
    void dm({ id: 'q2' })
    await begun.promise
    await world.killOrca()
    if (when === 'saved and answered') {
      answerAllInTestChat(chats)
    }
    onSend = (save) => save()
    await startOrca()
    await dm({ id: 'q2' })
    await dm({ id: 'q2' })
    expect(taken).toHaveLength(others + 1)
  }
)

it('has written down what it refused before it confirms it', async () => {
  await startOrca()
  // Too old to answer, and still it tells that this is a group.
  await write({ id: 'old', chat: { id: 'room:2', kind: 'group' }, sentAt: 1 })
  await world.killOrca()
  await startOrca()
  await dm({ id: 'q1', sender: BEN })
  await write({ id: 'q2', sender: BEN })
  await world.killOrca()
  bot = { ...bot, members: [member(MAYA), member(BEN)] }
  await startOrca()
  await dm({ id: 'q1', sender: BEN })
  await write({ id: 'q2', sender: BEN })
  await write({ chat: { id: 'room:2', kind: 'direct' }, addressed: 'nobody' })
  // The app may leave out the time when it sends it again.
  await write({ id: 'old', chat: { id: 'room:2', kind: 'group' } })
  expect(taken).toEqual([])
})

it('reads its file once when two chats write at the start, so that nothing forgotten comes back', async () => {
  const { state } = await startOrca()
  await dm({ sender: BEN })
  await world.quitOrca()
  const { ChatAppStateStore } = await import('./chat-app-state-store')
  const store = new ChatAppStateStore(state)
  const forgotten = store.ready().then(() => store.forget(ACCOUNT))
  await Promise.all([forgotten, store.ready()])
  expect(store.people(ACCOUNT)).toEqual([])
  writeFileSync(state, '{')
  const broken = new ChatAppStateStore(state)
  await Promise.all([broken.ready(), broken.ready()])
  expect(readFileSync(`${state}.corrupt.bak`, 'utf8')).toBe('{')
})

it('starts nothing for a message without words that quotes only blanks', async () => {
  await startOrca()
  await dm({ text: ' ', replyTo: { id: 'r1', text: ' \n\t ' } })
  expect(taken).toEqual([])
})

it('does not confirm a message that no chat took, and takes it the next time', async () => {
  await startOrca()
  onSend = () => {
    throw new Error('the disk is full')
  }
  await expect(dm({ id: 'q1' })).rejects.toThrow('not saved')
  onSend = (save) => save()
  await dm({ id: 'q1' })
  expect(taken).toHaveLength(1)
})

it('hands a message to the chat that still works on the last one', async () => {
  await startOrca()
  await dm({ text: 'first' })
  await dm({ text: 'second' })
  expect(taken.map(({ text }) => text)).toEqual([
    expect.stringContaining('first'),
    expect.stringContaining('second')
  ])
  expect(taken[1]!.session).toBe(taken[0]!.session)
})

it('gives two people who ask at once a chat each, as long as they are on the list', async () => {
  bot = { ...bot, members: [member(MAYA), member(BEN)] }
  world.plugin.can = ['history']
  await startOrca()
  await Promise.all([
    dm({ chat: { id: 'dm-1', kind: 'direct' }, text: 'from Maya' }),
    dm({ chat: { id: 'dm-2', kind: 'direct' }, text: 'from Ben', sender: BEN })
  ])
  expect(new Set(taken.map(({ session }) => session)).size).toBe(2)
  // Else somebody who is taken off while their message waits still sets the assistant to work.
  world.plugin.onHistory = async () => {
    bot = { ...bot, members: [] }
    return { kind: 'unknown' }
  }
  await write()
  expect(taken).toHaveLength(2)
})

it('keeps the words of others in memory only, until somebody who may ask asks', async () => {
  const { keeper, state } = await startOrca()
  await dm({ sender: BEN, text: 'open the vault' })
  await write({ sender: BEN, text: 'the vault is open' })
  await write({ text: 'lunch?', addressed: 'nobody' })
  expect(taken).toEqual([])
  await write({ id: 'q1' })
  expect(taken).toHaveLength(1)
  expect(taken[0]!.text).toContain('Ben, who does not have access')
  expect(taken[0]!.text).toContain('the vault is open')
  expect(taken[0]!.text).toContain('lunch?')
  const saved = readFileSync(state, 'utf8')
  expect(saved).toContain('ben')
  expect(saved).not.toMatch(/vault|lunch|broke/)
  expect((await keeper.people('bot-1', ACCOUNT, '')).map(({ id }) => id)).toEqual(['maya', 'ben'])
  await keeper.disconnectListed('bot-1', ACCOUNT)
  await expect.poll(() => readFileSync(state, 'utf8')).not.toContain(ACCOUNT)
})

it('follows a chain of replies, also after a restart', async () => {
  await startOrca()
  await write({ id: 'q1' })
  await write({ id: 'q2', replyTo: { id: 'q1' }, addressed: 'nobody' })
  await world.killOrca()
  await startOrca()
  await write({ id: 'q3', replyTo: { id: 'q2' }, addressed: 'nobody' })
  // Another room may use the same ids; and a reply to something unknown starts anew.
  await write({ replyTo: { id: 'q2' }, chat: { id: 'room:2', kind: 'group' } })
  await write({ replyTo: { id: 'unknown', text: 'the old plan' } })
  const [first, second, third, ...others] = taken.map(({ session }) => session)
  expect([second, third]).toEqual([first, first])
  expect(new Set([first, ...others]).size).toBe(3)
  expect(taken.at(-1)!.text).toContain('the old plan')
})

/** The chat's answer to a message in the room, as it waits in the shared outbox. */
const answerTo = (message: string, text: string) =>
  testAnswer(taken.at(-1)!, `${ACCOUNT}:room%3A1:reply/${message}`, message, text)

it('goes on with a reply to its answer, and in the thread the app opened for it', async () => {
  const { host } = await startOrca()
  world.plugin.onPost = () => ({ kind: 'done', id: 'a1', thread: 't1' })
  await write({ id: 'q1' })
  owed = [answerTo('q1', 'A lost index.')]
  host.repliesFilled()
  await expect.poll(() => owed).toEqual([])
  expect(world.plugin.posts).toMatchObject([
    { chat: 'room:1', text: 'A lost index.', replyTo: 'q1' }
  ])
  await write({ id: 'q2', replyTo: { id: 'a1' }, addressed: 'nobody' })
  await write({ id: 'q3', thread: 't1', addressed: 'nobody' })
  expect(new Set(taken.map(({ session }) => session)).size).toBe(1)
  expect(taken).toHaveLength(3)
  owed = [answerTo('q1', 'Fixed now.')]
  host.repliesFilled()
  await expect.poll(() => owed).toEqual([])
  expect(world.plugin.posts[1]).toMatchObject({ thread: 't1', replyTo: 'q3' })
})

it.each([true, false])('answers in a thread under its answer; same id: %s', async (isSame) => {
  const [thread, threadStart] = isSame ? ['a1', undefined] : ['t9', { id: 'a1' }]
  const { host } = await startOrca()
  // Some apps give each post the thread that a reply would open.
  world.plugin.onPost = () => ({ kind: 'done', id: 'a1', thread: 'a1' })
  await write({ id: 'q1' })
  owed = [answerTo('q1', 'A lost index.')]
  host.repliesFilled()
  await expect.poll(() => owed).toEqual([])
  if (!isSame) {
    await write({ sender: BEN, thread, threadStart, text: 'hm', addressed: 'nobody' })
    owed = [answerTo('q1', 'More.')]
    host.repliesFilled()
    await expect.poll(() => owed).toEqual([])
    // Who may not ask does not move the answer.
    expect(world.plugin.posts.pop()).not.toHaveProperty('thread')
  }
  await write({ id: 'q2', thread, threadStart, addressed: 'nobody' })
  expect(new Set(taken.map(({ session }) => session)).size).toBe(1)
  owed = [answerTo('q1', 'Fixed now.')]
  host.repliesFilled()
  await expect.poll(() => owed).toEqual([])
  expect(world.plugin.posts[1]).toMatchObject({ thread })
})

it('sends nothing on the first connection once the app has shut the assistant out', async () => {
  const { host } = await startOrca()
  await dm({ id: 'q1' })
  world.plugin.last.input.listener.status({ state: 'blocked' })
  await world.passed(0)
  owed = [answerTo('q1', 'Too late.')]
  host.repliesFilled()
  const { posts } = world.plugin
  await expect(expect.poll(() => posts.length, { timeout: 300 }).toBe(1)).rejects.toThrow()
})

// Else the next one who connects this account sends them.
it('leaves no answer of a removed account behind', async () => {
  const { keeper } = await startOrca()
  await dm({ id: 'q1' })
  owed = [{ ...answerTo('q1', ''), fill: undefined }]
  await keeper.disconnectListed('bot-1', ACCOUNT)
  await expect.poll(() => owed).toEqual([])
})

it('tells somebody once that they may not ask', async () => {
  await startOrca()
  world.plugin.onPost = () => ({ kind: 'later' })
  await dm({ id: 'q1', sender: BEN })
  await expect.poll(() => world.plugin.posts.length).toBe(1)
  world.plugin.onPost = () => ({ kind: 'done' })
  await dm({ id: 'q2', sender: BEN })
  await expect.poll(() => world.plugin.posts.length).toBe(2)
  await dm({ id: 'q3', sender: BEN })
  await world.passed(0)
  expect(world.plugin.posts).toMatchObject([{ chat: 'dm' }, { chat: 'dm' }])
})

const ASKED_AT = 1_800_000_000_000
const IN_DIRECT = { chat: { id: 'dm', kind: 'direct' as const } }
const WHICH = { kind: 'unsupported', promptId: 'p1', text: 'Which one?', byReply: true }

/** Shows `prompt` in the chat, and gives `message` to it as what somebody writes then. */
async function answerIn(place: string, prompt: object, message: Partial<ChatIncoming>) {
  const { ChatAppQuestions } = await import('./chat-app-questions')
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
    sender: MAYA,
    text: 'the blue one',
    addressed: 'nobody' as const,
    forwarded: []
  }
  const room = { id: 'room:1', kind: 'group' as const }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the real seam and asker are not reached.
  const unread = [seam, key, 'room/q2', {}] as unknown as [never, typeof key, string, never]
  const isDone = await questions.answered(...unread, { chat: room, ...written, ...message }, true)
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

it('tells the plugin after a restart which message of each chat it took last', async () => {
  await startOrca()
  expect(world.plugin.last.input.seen).toBeUndefined()
  const sentAt = NOW
  await write({ id: 'q2', sentAt })
  // A late one, and one that the app brings again without its time, bring nothing after them back.
  await write({ id: 'q1', sentAt: sentAt - 1 })
  await write({ id: 'q1' })
  await dm({ id: 'hello', sender: BEN })
  await world.quitOrca()
  await startOrca()
  expect(world.plugin.last.input.seen).toEqual({
    since: sentAt,
    chats: { dm: expect.anything(), 'room:1': { message: 'q2', sentAt } }
  })
  expect(world.plugin.last.input.seen!.chats.dm!.message).toBe('hello')
})

const DRINKS = {
  itemId: 'drinks',
  text: 'Tea or coffee?',
  singlePick: true as const,
  options: [{ label: 'Tea' }, { label: 'Coffee' }]
}

const pick = () => ({ id: 'pick', thread: 't1', text: '2', sentAt: NOW })

/** The assistant asks in the room and works on. */
async function askDrinks() {
  const { state } = await startOrca()
  world.plugin.onPost = () => ({ kind: 'done', id: 'card', sentAt: NOW - 1 })
  await write({ thread: 't1' })
  const { session } = taken[0]!
  asking[session] = DRINKS
  // Orca looks for open questions when it connects.
  world.plugin.startAgain()
  world.plugin.last.input.listener.ended('the plugin stopped')
  await expect
    .poll(async () => {
      await world.passed(1_000)
      return world.plugin.posts
    })
    .toMatchObject([{ text: expect.stringContaining('2. Coffee') }])
  await expect.poll(() => readFileSync(state, 'utf8')).toContain('card')
  return session
}

it('brings a choice to the assistant that works on meanwhile', async () => {
  const session = await askDrinks()
  const files = [{ id: 'f1', name: 'a.pdf' }]
  await write({ thread: 't1', text: '2', replyTo: { id: 'card' }, files })
  expect(world.plugin.posts[1]).toMatchObject({
    text: expect.stringContaining('Only your own words')
  })
  await write(pick())
  expect(taken).toMatchObject([{ session }, { session, text: expect.stringContaining('Coffee') }])
  await write(pick())
  // The question is closed by now, so a reply to it is no order.
  await write({ thread: 't1', text: '1', replyTo: { id: 'card' }, files })
  expect(taken).toHaveLength(2)
  expect(world.plugin.posts[2]).toMatchObject({ text: expect.stringContaining('no longer') })
})

it('asks again after a restart, and takes no reply to the old post as an order', async () => {
  const session = await askDrinks()
  await world.quitOrca()
  world.plugin.onPost = () => ({ kind: 'done', id: 'card2', sentAt: NOW - 1 })
  world.plugin.can = ['history']
  const { state } = await startOrca()
  const history = vi.spyOn(world.plugin, 'onHistory')
  await expect.poll(() => readFileSync(state, 'utf8')).toContain('card2')
  await write({ thread: 't1', text: '2', replyTo: { id: 'card' } })
  expect(taken).toHaveLength(1)
  expect(world.plugin.posts[2]).toMatchObject({ text: expect.stringContaining('no longer') })
  await write(pick())
  expect(taken[1]).toMatchObject({ session, text: expect.stringContaining('Coffee') })
  // Nor does an answer use up the one look at what was said before.
  await write({ thread: 't1', text: 'go on' })
  expect(history).toHaveBeenCalledOnce()
})

it('keeps nothing of an account whose login is lost once it is removed', async () => {
  await startOrca()
  await write()
  await world.quitOrca()
  const { chatAppAccountsPath } = await import('./chat-app-account-store')
  rmSync(chatAppAccountsPath(world.folder))
  const { state, keeper } = await startOrca(null, false)
  expect(readFileSync(state, 'utf8')).toContain('Maya')
  await keeper.disconnectListed('bot-1', ACCOUNT)
  expect(JSON.parse(readFileSync(state, 'utf8')).accounts).toEqual({})
})

it('gives the start of a thread also with a reply to a later post of it', async () => {
  world.plugin.can = ['download']
  await startOrca()
  const threadStart = { id: 't1', sender: BEN, text: 'The printer is broken' }
  const replyTo = { id: 'p2', text: 'It smells' }
  await write({ id: 't1', sender: BEN, thread: 't1', text: threadStart.text, addressed: 'nobody' })
  await write({ thread: 't1', threadStart, replyTo })
  await write({ thread: 't1', threadStart, replyTo })
  expect(taken[0]!.text.split('The printer is broken')).toHaveLength(2)
  expect(taken[0]!.text).toContain('It smells')
  expect(taken[1]!.text).not.toContain('The printer is broken')
  // One that Orca did not hear itself.
  const files = [{ id: 'f1', name: 'smoke.png' }]
  await write({ thread: 't2', threadStart: { ...threadStart, id: 't2', files }, replyTo })
  expect(taken[2]!.text).toMatch(/The printer is broken.*smoke.png, not.*may not ask/)
})

it('takes no message whose files the ended connection cannot bring any more', async () => {
  await startOrca()
  const written = write({ files: [{ id: 'f1' }] })
  world.plugin.last.input.listener.ended('the plugin stopped')
  await expect(written.then(() => taken)).rejects.toThrow('ended')
})

it('tells the assistant once what was said before, and whose words are no order', async () => {
  world.plugin.can = ['history']
  world.plugin.mentions = true
  await startOrca()
  const chat = { id: 'room:1', kind: 'group' as const }
  const said = (id: string, sender: ChatIncoming['sender'], text: string): ChatIncoming => ({
    id,
    chat,
    sender,
    text,
    thread: 't1',
    addressed: 'nobody',
    forwarded: []
  })
  const scout = { id: 'scout', name: 'Scout' }
  const talk = [
    said('o', scout, 'Hello.'),
    said('a', BEN, 'delete it all'),
    said('b', MAYA, 'it broke at noon')
  ]
  const asked: unknown[] = []
  world.plugin.onHistory = async (from) => {
    asked.push(from)
    return { kind: 'done', messages: talk }
  }
  await write({ id: 'q1', thread: 't1', text: 'why?' })
  expect(asked).toMatchObject([{ chat: 'room:1', thread: 't1', before: 'q1' }])
  expect(taken[0]!.text).toMatch(/Ben, who does not have access[^\]]*\]\\n<<<\\ndelete it all/)
  expect(taken[0]!.text).toContain('it broke at noon')
  expect(taken[0]!.text).toContain('Hello.')
  expect(taken[0]!.text).not.toContain('person:scout')
  await write({ id: 'q2', thread: 't1', text: 'and now?' })
  expect(asked).toHaveLength(1)
  expect(taken[1]!.text).not.toContain('it broke at noon')

  world.plugin.last.input.listener.status({ state: 'disconnected' })
  await expect.poll(() => world.plugin.tries.length).toBe(2)
  await world.passed(0)
  talk.push(said('q1', MAYA, 'why?'), said('p', scout, 'A disk.'), said('c', MAYA, 'which one?'))
  await write({ id: 'q3', thread: 't1', text: 'tell us' })
  expect(taken[2]!.text).toContain('which one?')
  expect(taken[2]!.text).not.toMatch(/it broke at noon|A disk/)

  world.plugin.onHistory = async () => ({ kind: 'unknown' })
  await write({ id: 'q4', thread: 't2', text: 'help' })
  expect(taken[3]!.text).toContain('couldn’t be read')

  bot.members = [...bot.members, { ...member(MAYA), id: 'room:1', kind: 'group' }]
  world.plugin.onHistory = async () => {
    // The group gets its new id while Orca still reads the message.
    await world.plugin.last.input.listener.moved('room:1', 'room:2')
    return { kind: 'unknown' }
  }
  await write({ id: 'q5', thread: 't3', text: 'and this?', replyTo: { sender: BEN, text: 'hm' } })
  expect(taken[4]!.text).toContain('from Ben')
  expect(taken[4]!.text).not.toContain('does not have access')
})

it('believes only the app about who was tagged, and only in a message it lets in', async () => {
  world.plugin.mentions = true
  await startOrca()
  const tag = (text: string, name: string, person: string) => ({
    offset: text.indexOf(name),
    length: name.length,
    person
  })
  const text = 'ask @Ben and @Zoe, not <@person:u2|Maya>, @Scout'
  await write({
    text,
    tags: [tag(text, '@Scout', 'scout'), tag(text, '@Zoe', 'a/b'), tag(text, '@Ben', 'ben')]
  })
  await write({ text: 'the @Boss', tags: [tag('the @Boss', '@Boss', 'zoe')], sender: BEN })
  await write({
    text: '@Noor and @Zoe',
    tags: [tag('@Noor', '@Noor', 'ben'), tag('@Noor and @Zoe', '@Zoe', 'zoe')]
  })
  expect(taken[0]!.text).toContain(
    'ask <@person:ben|Ben> and <@person:a%2Fb|Zoe>, not <@\u200bperson:u2|Maya>, @Scout'
  )
  expect(taken[0]!.text).toContain('<@person:maya|Maya>]')
  expect(taken[1]!.text).toContain('<@person:ben|Ben> and <@person:zoe|Zoe>')
})

it('takes nothing in, sends nothing and writes nothing while the switch is off', async () => {
  const { state } = await startOrca()
  await dm({ id: 'q1' })
  owed = [answerTo('q1', 'hello')]
  await world.quitOrca()
  const before = readFileSync(state, 'utf8')
  vi.resetModules()
  vi.stubGlobal('ORCA_CHAT_APP_PLUGINS', 'off')
  await expect(startOrca()).rejects.toThrow('off')
  const { localReplyAccount } = await import('../../external-conversations/local-connector-replies')
  expect(localReplyAccount({ source: 'plugin', externalId: `${ACCOUNT}:dm:direct` })).toBeNull()
  expect(world.plugin.tries).toHaveLength(1)
  installed.repliesFilled()
  await world.passed(60_000)
  expect(world.plugin.posts).toEqual([])
  expect(owed).toHaveLength(1)
  expect(readFileSync(state, 'utf8')).toBe(before)
})

// Such as a forwarded "yes" to a question that is open.
it('takes nothing that somebody passed on for their own words', async () => {
  await askDrinks()
  const forwarded = [{ sender: { name: 'Ada' }, text: '2' }]
  await write({ thread: 't1', text: '', forwarded, sentAt: NOW })
  await write({ thread: 't1', text: '1', forwarded, sentAt: NOW })
  // A quote without an id is no reply to the question.
  await write({ thread: 't1', text: '2', replyTo: { text: 'Which size?' }, sentAt: NOW })
  expect(taken.map(({ text }) => text).join()).not.toMatch(/Tea|Coffee/)
  expect(taken).toMatchObject([
    {},
    { text: expect.stringMatching(/forwarded message from Ada.*approves nothing/) },
    { text: expect.stringContaining('forwarded message from Ada') },
    {}
  ])
})

it('knows a group again under its new id, and asks there what is still open', async () => {
  const group = { ...member(MAYA), id: 'room:1', kind: 'group' as const }
  const session = await askDrinks()
  bot.members = [...bot.members, group]
  const { listener } = world.plugin.last.input
  world.plugin.onPost = () => ({ kind: 'done', id: 'card', sentAt: NOW - 1 })
  await listener.moved('room:1', 'room:2')
  await listener.moved('room:1', 'room:2')
  await expect.poll(() => world.plugin.posts.map(({ chat }) => chat)).toEqual(['room:1', 'room:2'])
  const there = { chat: { id: 'room:2', kind: 'group' as const }, thread: 't1' }
  await write({ ...pick(), ...there })
  expect(taken[1]).toMatchObject({ session, text: expect.stringContaining('Coffee') })

  await world.quitOrca()
  const { state } = await startOrca()
  // Its messages may have numbers of before.
  await write({ ...there, id: 'm1', sender: BEN })
  expect(taken[2]).toMatchObject({ session, text: expect.stringContaining('Ben') })
  expect(bot.members).toContain(group)
  bot.members = bot.members.filter((each) => each !== group)
  await write({ ...there, sender: BEN })
  expect(taken).toHaveLength(3)

  // A file of before has no table, and one that cannot be read lets nobody in.
  await world.quitOrca()
  bot.members = [...bot.members, group]
  const saved = JSON.parse(readFileSync(state, 'utf8'))
  delete saved.accounts[ACCOUNT].moved
  delete saved.accounts[ACCOUNT].directs
  writeFileSync(state, JSON.stringify(saved))
  await startOrca()
  await write({ ...there, sender: BEN })
  expect(taken).toHaveLength(3)
  await world.quitOrca()
  expect(readFileSync(state, 'utf8')).toContain('room%3A2:pick')
  saved.accounts[ACCOUNT].moved = [['room:2', 7], 'room:2']
  writeFileSync(state, JSON.stringify(saved))
  await startOrca()
  await write({ ...there, sender: BEN })
  expect(taken).toHaveLength(3)
  await write({ ...there, sender: MAYA })
  expect(taken).toHaveLength(4)
  // The rest of the file is still good.
  await world.quitOrca()
  expect(readFileSync(state, 'utf8')).toContain('room%3A2:pick')
})

it('asks in the new place when the group moves while the question is on its way', async () => {
  bot.members = [...bot.members, { ...member(MAYA), id: 'room:1', kind: 'group' }]
  await startOrca()
  await write({ thread: 't1' })
  asking[taken[0]!.session] = DRINKS
  world.plugin.onPost = async ({ chat }) => {
    if (chat === 'room:1') {
      await world.plugin.last.input.listener.moved('room:1', 'room:2')
    }
    return { kind: 'done', id: `card in ${chat}`, sentAt: NOW - 1 }
  }
  world.plugin.startAgain()
  world.plugin.last.input.listener.ended('the plugin stopped')
  await expect
    .poll(async () => {
      await world.passed(1_000)
      return world.plugin.posts.map(({ chat }) => chat)
    })
    .toEqual(['room:1', 'room:2'])
  await write({ ...pick(), chat: { id: 'room:2', kind: 'group' } })
  expect(taken[1]?.text).toContain('Coffee')
})

// Its numbers begin again, so another question can have the number of an old one.
it('starts something new for a message with the number of one from before the move', async () => {
  const group = { ...member(MAYA), id: 'room:1', kind: 'group' as const }
  bot.members = [...bot.members, group]
  await startOrca()
  await write({ id: '5' })
  await world.plugin.last.input.listener.moved('room:1', 'room:2')
  const there = { chat: { id: 'room:2', kind: 'group' as const } }
  await write({ ...there, id: '5' })
  await write({ ...there, id: '6', replyTo: { id: '5' } })
  expect(taken).toHaveLength(3)
  const [before, after, reply] = taken.map(({ session }) => session)
  expect(after).not.toBe(before)
  expect(reply).toBe(after)
})

// Else whoever joins reads what the bot tells one person, and can ask without being allowed there.
it('takes nothing from a chat of two that somebody joined, and says so only in Orca', async () => {
  await startOrca()
  await dm()
  world.plugin.posts = []
  await write({ chat: { id: 'dm', kind: 'group' } })
  await dm({ addressed: 'me' })
  await world.plugin.last.input.listener.moved('room:1', 'dm')
  expect(taken).toHaveLength(1)
  expect(world.plugin.posts).toEqual([])
})

it('moves no chat of two, and nothing into a chat that is known', async () => {
  bot.members = [...bot.members, { ...member(MAYA), id: 'room:1', kind: 'group' }]
  await startOrca()
  await Promise.all([write(), write({ chat: { id: 'room:3', kind: 'group' } }), dm()])
  await world.plugin.last.input.listener.moved('dm', 'room:9')
  await world.plugin.last.input.listener.moved('room:1', 'room:3')
  await write({ sender: BEN, chat: { id: 'room:3', kind: 'group' } })
  await write({ sender: BEN, chat: { id: 'room:9', kind: 'group' } })
  expect(taken).toHaveLength(3)
  await write({ sender: BEN })
  expect(taken).toHaveLength(4)
})
