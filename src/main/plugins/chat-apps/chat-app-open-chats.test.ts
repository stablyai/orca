import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { loadMarkdownParser } from '#shared/markdown/blank-markdown'
import type { ChatIncoming } from '#shared/plugins/workers/plugin-chat-protocol'
import { makeTestBot } from '../../bots/core/bot.test-fixture'
import { makeFakeJournal } from '../../lark/__tests__/fake-reply-journal'
import type { PluginChatConnection } from '../workers/parent-process/plugin-worker-chat-connections'
import type { ChatAppOwnerNotice } from './chat-app-answer-rows'
import { ChatAppInbox } from './chat-app-inbox'
import { ChatAppOutbox } from './chat-app-outbox'
import { ChatAppPresses } from './chat-app-presses'
import { ChatAppQuestions } from './chat-app-questions'
import { ChatAppStateStore } from './chat-app-state-store'
import { ChatAppWorkingPosts } from './chat-app-working-posts'

const ID = 'acme.my-app/my-app/chat.example.com/scout'
const DM = `${ID}:dm:direct`
const CONVERSATION = { source: 'plugin', externalId: DM }
const NOOR = { id: 'noor', name: 'Noor' }
const ACCOUNT = {
  id: ID,
  binding: 'b1',
  botId: 'bot-1',
  appName: 'My App',
  me: 'scout',
  owner: 'noor'
}
const APPROVAL = {
  kind: 'approval',
  promptId: 'p1',
  tool: 'Bash',
  summary: 'cat the private plan',
  options: [
    { id: 'yes', label: 'Allow' },
    { id: 'no', label: 'Deny' }
  ]
}

let folder: string
let quit: () => void
// Else its first load can take longer than `settled` waits.
beforeAll(loadMarkdownParser)
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  folder = mkdtempSync(join(tmpdir(), 'orca-chat-grown-'))
  quit = () => undefined
})
afterEach(() => {
  quit()
  vi.useRealTimers()
  rmSync(folder, { recursive: true, force: true })
})

/** Orca with one chat of two. Somebody joins it at the step `growsAt`: each call to the app, to the
 *  chat of the assistant or to the disk is one, and grows while it is under way. */
async function startOrca(growsAt: number, buttons: number) {
  quit()
  const path = join(folder, `${Math.random()}.json`)
  const state = new ChatAppStateStore(path)
  const saved = makeFakeJournal()
  /** What reached the app after somebody joined, and everything. */
  const late: unknown[] = []
  /** Each notice, and whether the chat was closed on the disk by then. */
  const told: [string, boolean][] = []
  const all: unknown[] = []
  let steps = 0
  let hasGrown = false
  const step = async () => {
    if (steps++ === growsAt) {
      const saved = inbox.grew(ID, { id: 'dm', kind: 'group' }, false)
      // From this moment on, and not once it is on the disk.
      hasGrown = true
      await saved
    }
  }
  let posts = 0
  const writes = async (what: string, chat: string, shown: unknown) => {
    all.push([what, chat, shown])
    if (hasGrown && chat === 'dm') {
      late.push([what, shown])
    }
    await step()
  }
  const connection: PluginChatConnection = {
    me: { id: 'scout' },
    can: ['edit', 'remove', 'busy', 'history'],
    limits: {
      text: { max: 300, countIn: 'characters' },
      files: { maxBytes: 1_000 },
      ...(buttons ? { buttons: { max: buttons } } : {})
    },
    start: () => undefined,
    gone: new AbortController().signal,
    close: async () => undefined,
    send: async ({ chat, text, files }) => {
      const id = `post-${++posts}`
      await writes('send', chat, text || files)
      return { kind: 'done', id, sentAt: 1 }
    },
    edit: async ({ chat }, { text }) => {
      await writes('edit', chat, text)
      return { kind: 'done' }
    },
    remove: async () => ({ kind: 'done' }),
    busy: async ({ chat }, on) => {
      await (on ? writes('busy', chat, on) : undefined)
      return { kind: 'done' }
    },
    history: async ({ chat }) => {
      await writes('history', chat, '')
      return { kind: 'done', messages: [] }
    },
    download: async () => ({ kind: 'unknown' }),
    openDirect: async () => ({ kind: 'done', chat: 'dm' }),
    find: async () => ({ kind: 'unknown' }),
    isMember: async () => ({ kind: 'unknown' })
  }
  let tell: (event: never) => void = () => undefined
  const seam = {
    watch: (_target: unknown, listener: typeof tell) => {
      tell = listener
      return () => undefined
    },
    compacting: () => [],
    linkedChat: () => null,
    promptShown: () => undefined,
    receipts: {
      known: () => false,
      run: (_key: unknown, _id: string, _way: string, _words: string[], go: () => unknown) => go()
    },
    answer: async () => {
      // An old question is closed, whoever presses.
      void (hasGrown && late.push('answered'))
      await step()
      return { outcome: 'accepted' }
    },
    cancel: async () => {
      void (hasGrown && late.push('stopped'))
      await step()
      return { outcome: 'accepted' }
    }
  }
  const bot = makeTestBot({ id: 'bot-1' })
  const journal = async () => {
    await step()
    return saved.journal
  }
  const shared = {
    state,
    journal,
    bot: () => bot,
    seam: () => seam,
    host: () => ({}),
    tellOwner: ({ code }: ChatAppOwnerNotice) =>
      told.push([code, readFileSync(path, 'utf8').includes('"closed":["dm"]')]),
    botExists: () => true
  }
  const outbox: ChatAppOutbox = new ChatAppOutbox({
    ...shared,
    drained: (account) => working.clean(account)
  })
  const working = new ChatAppWorkingPosts({ ...shared, outbox })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a question uses only these members.
  const questions = new ChatAppQuestions({ ...shared, outbox, working } as never)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: as above.
  const presses = new ChatAppPresses({ ...shared, outbox, questions, working } as never)
  const press = presses.pressed.bind(presses)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: nothing here starts an assistant.
  const inbox = new ChatAppInbox({ ...shared, outbox, questions, working, press } as never)
  quit = () => {
    outbox.close()
    state.close()
  }
  await state.ready()
  state.isGroup(ID, { id: 'dm', kind: 'direct' })
  state.isWith(ID, 'dm', 'noor')
  outbox.connected(ACCOUNT, connection)
  questions.watch()
  const settled = async (ms = 3_000) => {
    for (let quiet = 0, before = steps; quiet < 4; before = steps) {
      await state.saved()
      await vi.advanceTimersByTimeAsync(ms)
      quiet = steps === before ? quiet + 1 : 0
    }
  }
  /** The buttons that the app was given last. */
  const given: { id: string }[] = []
  const { send } = connection
  connection.send = (post) => {
    given.splice(0, Infinity, ...(post.buttons ?? given))
    return send(post)
  }
  return {
    state,
    saved,
    outbox,
    working,
    inbox,
    all,
    late,
    told,
    given,
    settled,
    hasGrown: () => hasGrown,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only what is read of such an event.
    news: (event: object) => tell({ conversation: CONVERSATION, ...event } as never),
    press: async (button: string, message: string) => {
      const at = { chat: 'dm', message }
      const { post } = await press(ACCOUNT, { id: 'k1', at, button, sender: NOOR })
      if (post) {
        // The app applies it at once.
        await writes('press', 'dm', post.text)
      }
    },
    reply: (text: string, to: string, more: Partial<ChatIncoming> = {}) =>
      inbox.received(
        ACCOUNT,
        {
          id: 'm9',
          chat: { id: 'dm', kind: 'direct' },
          sender: NOOR,
          text,
          addressed: 'me',
          forwarded: [],
          replyTo: { id: to },
          ...more
        },
        async () => false,
        () => true
      )
  }
}
type Orca = Awaited<ReturnType<typeof startOrca>>

const answer = async ({ saved, outbox }: Orca, prose: string) => {
  const fill = {
    outcome: 'answered' as const,
    answerDeliveryId: 'dm/q1',
    prose,
    filledAt: Date.now()
  }
  const row = saved.rows.find(({ deliveryId }) => deliveryId === 'dm/q1')
  if (row) {
    row.fill = fill
  } else {
    const at = { account: `plugin:${ID}`, deliveryId: 'dm/q1', messageId: 'q1' }
    const conversation = { source: 'plugin' as const, externalId: DM }
    saved.rows.push({ ...at, conversation, sessionId: 's1', epoch: 'e1', queued: false, fill })
  }
  outbox.repliesFilled()
}
const begin = ({ saved, working }: Orca) => {
  const at = { account: `plugin:${ID}`, deliveryId: 'dm/q1', messageId: 'q1' }
  const conversation = { source: 'plugin' as const, externalId: DM }
  saved.rows.push({ ...at, conversation, sessionId: 's1', epoch: 'e1', queued: false })
  working.begin(ID, DM, 'dm/q1', { chat: 'dm', message: 'q1' })()
}

/** Every way in which something of a chat of two gets to the app. */
const WAYS: Record<string, { buttons?: number; writes: number; run: (orca: Orca) => unknown }> = {
  'a long answer': { writes: 2, run: (orca) => answer(orca, `${'private plan. '.repeat(35)}`) },
  files: {
    writes: 2,
    run: ({ outbox }) => {
      const file = { name: 'plan.pdf', path: '/tmp/plan.pdf', isImage: false }
      return outbox.filesTo(DM)!.send([file, file], { id: 'a1', hasWords: false })
    }
  },
  'a short word': { writes: 1, run: ({ outbox }) => outbox.say(ID, DM, 'private plan') },
  'a question that is closed in Orca': {
    buttons: 5,
    writes: 2,
    run: async ({ news, settled }) => {
      news({ kind: 'prompt', prompt: APPROVAL })
      await settled(10)
      news({ kind: 'prompt', prompt: APPROVAL, answered: true, answeredWith: 'Allow' })
    }
  },
  'a press on a button': {
    buttons: 5,
    writes: 2,
    run: async ({ news, settled, given, press }) => {
      news({ kind: 'prompt', prompt: APPROVAL })
      await settled(10)
      await press(given[0]?.id ?? '', 'post-1')
    }
  },
  'a typed yes': {
    writes: 2,
    run: async ({ news, settled, reply }) => {
      news({ kind: 'prompt', prompt: APPROVAL })
      await settled(10)
      await reply('Allow', 'post-1').catch(() => undefined)
    }
  },
  'the working post, and its answer': {
    writes: 4,
    run: async (orca) => {
      begin(orca)
      await orca.settled(10)
      vi.spyOn(Date, 'now').mockReturnValue(1_800_000_010_000)
      orca.news({ kind: 'activity', text: 'Reading the private plan', turnId: 7 })
      await orca.settled(10)
      await answer(orca, 'private plan')
    }
  },
  'a typed stop': {
    writes: 3,
    run: async (orca) => {
      begin(orca)
      orca.news({ kind: 'turn-started', at: 7 })
      await orca.settled(10)
      await orca.reply('stop', 'post-1').catch(() => undefined)
    }
  },
  'a refusal': {
    writes: 1,
    run: ({ reply }) => reply('hi', 'q0', { sender: { id: 'eve' } })
  }
}

// Else whoever joined reads what was between two people.
it.each(Object.entries(WAYS))(
  'writes nothing of a chat of two once somebody joined, at whatever moment: %s',
  async (_name, { buttons = 0, writes, run }) => {
    const play = async (growsAt: number) => {
      vi.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000)
      const orca = await startOrca(growsAt, buttons)
      await run(orca)
      await orca.settled()
      return orca
    }
    expect((await play(Infinity)).all.length).toBeGreaterThanOrEqual(writes)
    let growsAt = 0
    for (; growsAt < 40; growsAt += 1) {
      const { late, hasGrown, state, working, reply, told, settled } = await play(growsAt)
      if (!hasGrown()) {
        break
      }
      working.begin(ID, DM, 'dm/q2', { chat: 'dm', message: 'q2' })()
      await reply('Allow', 'post-1', { id: 'm10', chat: { id: 'dm', kind: 'group' } })
      await settled()
      expect(late, `joined at step ${growsAt}`).toEqual([])
      expect(state.directWith(ID, 'noor')).toBeUndefined()
      // Once, and nothing about what stayed in Orca.
      expect(told).toEqual([['chatClosed', true]])
    }
    expect(growsAt).toBeGreaterThanOrEqual(writes)
    expect(growsAt).toBeLessThan(40)
  }
)

// Else one old message, a move or a crash opens it again, and whoever joined reads the rest.
it('keeps such a chat closed after a restart, whatever closed it', async () => {
  const path = join(folder, 'state.json')
  const start = async () => {
    const state = new ChatAppStateStore(path)
    await state.ready()
    quit = () => state.close()
    const none = async () => null
    const nothing = () => undefined
    const told: (string | undefined)[] = []
    const tellOwner = ({ about }: ChatAppOwnerNotice) => void told.push(about)
    const deps = { state, bot: nothing, journal: none, tellOwner, drained: nothing }
    return { state, told, outbox: new ChatAppOutbox(deps) }
  }
  const first = await start()
  for (const id of ['said', 'told', 'open']) {
    first.state.isGroup(ID, { id, kind: 'direct' })
  }
  first.state.isGroup(ID, { id: 'room', kind: 'group' })
  expect(await first.outbox.closes(ID, { id: 'said', kind: 'group' })).toBe(true)
  for (const id of ['told', 'never seen']) {
    expect(await first.outbox.closes(ID, { id, kind: 'group' }, true)).toBe(true)
  }
  expect(await first.outbox.closes(ID, { id: 'room', kind: 'group' }, true)).toBe(false)
  // The owner hears it once the account is connected.
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: nothing is sent here.
  first.outbox.connected(ACCOUNT, {} as never)
  const all = ['never seen', 'said', 'told'].map((id) => `chatClosed:${ID}:${id}`)
  await expect.poll(() => first.told.toSorted()).toEqual(all)
  first.outbox.connected(ACCOUNT, {} as never)
  // Without waiting for the disk: it is there already.
  const { state, outbox } = await start()
  for (const id of ['said', 'told', 'never seen']) {
    expect(await outbox.closes(ID, { id, kind: 'direct' })).toBe(true)
    expect(state.isWith(ID, id, 'noor')).toBe(false)
    expect(state.moved(ID, 'room', id)).toBe(false)
  }
  // Once each, also over the second connection.
  expect(first.told).toHaveLength(3)
  expect(state.moved(ID, 'room', 'room:2')).toBe(true)
  expect(await outbox.closes(ID, { id: 'open', kind: 'direct' })).toBe(false)
  // Also one that begins when Orca remembers no more groups.
  for (let group = 0; group < 10_000; group += 1) {
    state.isGroup(ID, { id: `g${group}`, kind: 'group' })
  }
  state.isGroup(ID, { id: 'late', kind: 'direct' })
  expect(await outbox.closes(ID, { id: 'late', kind: 'group' })).toBe(true)
})
