import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { ChatOutgoing, ChatDone } from '#shared/plugins/workers/plugin-chat-protocol'
import type { ConversationEvent } from '../../external-conversations/external-conversation-events'
import { makeFakeJournal } from '../../lark/__tests__/fake-reply-journal'
import type { PluginChatConnection } from '../workers/parent-process/plugin-worker-chat-connections'
import { ChatAppOutbox } from './chat-app-outbox'
import { ChatAppStateStore } from './chat-app-state-store'
import { ChatAppWorkingPosts } from './chat-app-working-posts'

const ID = 'acme.my-app/my-app/chat.example.com/scout'
const ROOM = `${ID}:room:reply/q1`
const ACCOUNT = {
  id: ID,
  binding: 'binding-1',
  botId: 'bot-1',
  appName: 'My App',
  me: 'scout',
  owner: 'maya'
}

let folder: string
let saved: ReturnType<typeof makeFakeJournal>
/** What stands in the chat, by the id of the post. */
let shown: Map<string, string>
/** Questions with a sign on them. */
let signs: Set<string>
/** How many posts were taken away. */
let gone: number
let can: string[]
/** Whether the app shows buttons; and the last one that it was given. */
let hasButtons: boolean
let button: string | undefined
/** Before the app takes a post, a change or a removal. */
let app: (call: 'send' | 'edit' | 'remove' | 'busy') => Promise<ChatDone | void> | void
/** The same for a "working" post alone. */
let asWorking: (message: ChatOutgoing) => Promise<ChatDone | void> | ChatDone | void
let quit: () => void
let written: () => Promise<void>
/** Everything that was to follow has followed: nothing here takes longer than the file of Orca. */
async function settled(ms = 20): Promise<void> {
  await written()
  await vi.advanceTimersByTimeAsync(ms)
  await written()
  await vi.advanceTimersByTimeAsync(0)
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  folder = mkdtempSync(join(tmpdir(), 'orca-chat-working-'))
  saved = makeFakeJournal()
  shown = new Map()
  signs = new Set()
  gone = 0
  can = ['edit', 'remove']
  hasButtons = false
  button = undefined
  app = () => undefined
  asWorking = () => undefined
  quit = () => undefined
})
afterEach(() => {
  quit()
  vi.useRealTimers()
  vi.restoreAllMocks()
  rmSync(folder, { recursive: true, force: true })
})

async function startOrca() {
  quit()
  const state = new ChatAppStateStore(join(folder, 'state.json'))
  written = () => state.saved()
  await state.ready()
  written = () => state.saved()
  state.met(ID, { id: 'maya' }, 'dm')
  const journal = async () => saved.journal
  const outbox: ChatAppOutbox = new ChatAppOutbox({
    state,
    bot: () => undefined,
    journal,
    tellOwner: () => undefined,
    drained: (account) => working.clean(account)
  })
  const working = new ChatAppWorkingPosts({ state, outbox, journal })
  const connection: PluginChatConnection = {
    me: { id: 'scout' },
    can,
    limits: {
      text: { max: 4_000, countIn: 'characters' },
      ...(hasButtons ? { buttons: { max: 5 } } : {})
    },
    start: () => undefined,
    gone: new AbortController().signal,
    close: async () => undefined,
    send: async (message) => {
      const { id, text } = message
      const said = (await app('send')) ?? (message.working ? await asWorking(message) : undefined)
      if (!said) {
        button = message.buttons?.[0]?.id
        shown.set(id, text)
      }
      return said ?? { kind: 'done', id }
    },
    edit: async ({ message }, { text, buttons }) => {
      const said = await app('edit')
      button = buttons[0]?.id
      shown.set(message, text)
      return said ?? { kind: 'done' }
    },
    remove: async ({ message }) => {
      const said = await app('remove')
      if (!said) {
        gone += 1
        shown.delete(message)
      }
      return said ?? { kind: 'done' }
    },
    download: async () => ({ kind: 'unknown' }),
    history: async () => ({ kind: 'unknown' }),
    openDirect: async () => ({ kind: 'unknown' as const }),
    find: async () => ({ kind: 'unknown' as const }),
    isMember: async () => ({ kind: 'unknown' as const }),
    busy: async ({ message }, on) => {
      const said = await app('busy')
      if (!said) {
        signs[on ? 'add' : 'delete'](message)
      }
      return said ?? { kind: 'done' }
    }
  }
  const connect = () => outbox.connected(ACCOUNT, connection)
  connect()
  quit = () => {
    outbox.close()
    state.close()
  }
  const ask = (message: string) => {
    saved.rows.push({
      account: `plugin:${ID}`,
      deliveryId: `room/${message}`,
      conversation: { source: 'plugin', externalId: ROOM },
      sessionId: 'chat-1',
      epoch: 'epoch',
      messageId: message,
      queued: false
    })
    return working.begin(ID, ROOM, `room/${message}`, { chat: 'room', message })
  }
  const answer = (...messages: string[]) => {
    for (const message of messages) {
      const row = saved.rows.find(({ messageId }) => messageId === message)!
      const answerDeliveryId = `room/${messages[0]}`
      const prose = `Answer to ${messages.join(' and ')}`
      row.fill = { outcome: 'answered', answerDeliveryId, prose, filledAt: Date.now() }
    }
    outbox.repliesFilled()
  }
  return { state, outbox, working, connection, connect, ask, answer }
}
const texts = () => [...shown.values()].map((text) => text.split('\n\nReply to')[0])
const WORKING = 'Working on it…'

it('shows one post for two questions, until both are answered', async () => {
  const { ask, answer } = await startOrca()
  const slow = Promise.withResolvers<void>()
  let removals = 0
  app = (call) => (call === 'remove' && ++removals ? slow.promise : undefined)
  ask('q1')()
  ask('q2')()
  await expect.poll(texts).toEqual([WORKING])
  answer('q1')
  await expect.poll(texts).toEqual([WORKING, 'Answer to q1'])
  await settled()
  expect(removals).toBe(0)
  answer('q2')
  await expect.poll(texts).toEqual([WORKING, 'Answer to q1', 'Answer to q2'])
  await settled()
  slow.resolve()
  await expect.poll(texts).toEqual(['Answer to q1', 'Answer to q2'])
  await settled()
  expect(gone).toBe(1)
})

it('takes the post away also when the answer is there before it', async () => {
  const slow = Promise.withResolvers<void>()
  const { ask, answer } = await startOrca()
  app = () => slow.promise
  ask('q1')()
  answer('q1')
  await settled()
  slow.resolve()
  await expect.poll(texts).toEqual(['Answer to q1'])
})

it('leaves no post of a question that the chat did not take', async () => {
  const slow = Promise.withResolvers<void>()
  const { ask, connect } = await startOrca()
  app = (call) => (call === 'send' ? slow.promise : undefined)
  const done = ask('q1')
  saved.rows.length = 0
  slow.resolve()
  await expect.poll(texts).toEqual([WORKING])
  connect()
  await settled()
  expect(texts()).toEqual([WORKING])
  done()
  await expect.poll(() => gone).toBe(1)
  expect(texts()).toEqual([])
})

it.each([
  ['turn-ended', ['edit', 'remove', 'busy']],
  ['unlinked', ['edit', 'remove', 'busy']],
  ['turn-ended', ['busy']],
  ['unlinked', ['busy']]
] as const)('leaves nothing after %s without an answer, with %s', async (kind, has) => {
  can = [...has]
  const { ask, state } = await startOrca()
  ask('q1')()
  await expect.poll(() => state.shown(ID)).toHaveLength(has.length === 1 ? 1 : 2)
  await expect.poll(() => [...signs]).toEqual(['q1'])
  await state.saved()
  const { working } = await startOrca()
  if (kind === 'turn-ended') {
    saved.rows.length = 0
  }
  const conversation = { source: 'plugin', externalId: ROOM }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only what is read of such an event.
  working.handle({ kind, conversation } as ConversationEvent)
  await expect.poll(() => [...signs, ...texts()]).toEqual([])
})

it('says what the assistant does as plain words that ring nobody', async () => {
  const { ask, working } = await startOrca()
  ask('q1')()
  await expect.poll(texts).toEqual([WORKING])
  vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 3_000)
  const conversation = { source: 'plugin', externalId: ROOM }
  const text = 'Reading *a*.ts for @all'
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only what is read of such an event.
  working.handle({ kind: 'activity', conversation, text } as ConversationEvent)
  await expect.poll(texts).toEqual(['Reading \\*a\\*.ts for @\u200ball'])
})

it('takes away after a restart what the last run left, but not what is still worked on', async () => {
  const first = await startOrca()
  first.ask('q1')()
  await expect.poll(texts).toEqual([WORKING])
  await expect.poll(() => first.state.shown(ID)).toHaveLength(1)
  await first.state.saved()
  const second = await startOrca()
  await settled()
  expect(texts()).toEqual([WORKING])
  second.answer('q1')
  await expect.poll(texts).toEqual(['Answer to q1'])
})

it('takes a post away by itself when the limit of the app is over, and not before', async () => {
  const { ask, answer, connect } = await startOrca()
  ask('q1')()
  await expect.poll(texts).toEqual([WORKING])
  let tries = 0
  app = (call) => {
    tries += Number(call === 'remove')
    return call === 'remove' && tries === 1
      ? Promise.resolve({ kind: 'later', afterMs: 0 })
      : undefined
  }
  answer('q1')
  await expect.poll(() => tries).toBe(1)
  connect()
  await settled(900)
  expect(tries).toBe(1)
  await settled(100)
  await expect.poll(texts).toEqual(['Answer to q1'])
})

it('takes the other posts away while one of them does not go', async () => {
  const { ask, answer } = await startOrca()
  ask('q1')()
  await expect.poll(texts).toEqual([WORKING])
  app = (call) => (call === 'remove' ? Promise.resolve({ kind: 'unknown' }) : undefined)
  answer('q1')
  await expect.poll(texts).toEqual([WORKING, 'Answer to q1'])
  await settled()
  app = () => undefined
  ask('q2')()
  answer('q2')
  await expect.poll(texts).toEqual(['Answer to q1', 'Answer to q2'])
})

it('holds up no answer, whatever the app does with the small posts', async () => {
  const slow = Promise.withResolvers<void>()
  const { ask, answer } = await startOrca()
  ask('q1')()
  await expect.poll(texts).toEqual([WORKING])
  app = (call) => (call === 'remove' ? slow.promise : undefined)
  answer('q1')
  await expect.poll(texts).toEqual([WORKING, 'Answer to q1'])
  asWorking = () => slow.promise
  ask('q2')()
  answer('q2')
  await expect.poll(texts).toEqual([WORKING, 'Answer to q1', 'Answer to q2'])
  slow.resolve()
  await expect.poll(texts).toEqual(['Answer to q1', 'Answer to q2'])
})

it('keeps the post of a question that comes while another one is looked at', async () => {
  const { ask, answer } = await startOrca()
  const { read } = saved.journal
  const slowRead = Promise.withResolvers<void>()
  ask('q1')()
  await expect.poll(texts).toEqual([WORKING])
  let looks = 0
  vi.spyOn(saved.journal, 'read').mockImplementation(async (...where) => {
    const rows = await read(...where)
    // The look that finds the first question answered.
    await (where[1]?.keys && rows.length === 0 && ++looks === 1 ? slowRead.promise : undefined)
    return rows
  })
  answer('q1')
  await expect.poll(() => looks).toBe(1)
  ask('q2')()
  slowRead.resolve()
  await settled()
  expect(texts()).toEqual([WORKING, 'Answer to q1'])
})

it('takes the posts of an account away before it goes, and waits only for a moment', async () => {
  const { ask, working } = await startOrca()
  ask('q1')()
  await expect.poll(texts).toEqual([WORKING])
  await working.leave(ID)
  expect(texts()).toEqual([])
  ask('q2')()
  app = () => new Promise(() => undefined)
  const left = working.leave(ID)
  await vi.advanceTimersByTimeAsync(3_000)
  await left
})

it('posts none beside a question that is gone', async () => {
  const { ask, answer } = await startOrca()
  asWorking = async ({ replyTo }) => (replyTo ? { kind: 'never', why: 'gone' } : undefined)
  ask('q1')()
  answer('q1')
  await expect.poll(texts).toEqual(['Answer to q1'])
  expect(gone).toBe(0)
})

it('posts none in an app that lacks one of the two calls, also after an update', async () => {
  for (const one of ['remove', 'edit']) {
    can = [one]
    const { ask } = await startOrca()
    ask('q0')()
    await settled()
    expect(texts()).toEqual([])
  }
  can = ['edit', 'remove']
  const { ask, answer, connect } = await startOrca()
  ask('q1')()
  await expect.poll(texts).toEqual([WORKING])
  can.length = 0
  const calls: string[] = []
  app = (call) => void calls.push(call)
  connect()
  answer('q1')
  await expect.poll(texts).toEqual([WORKING, 'Answer to q1'])
  await settled()
  expect(calls).toEqual(['send'])
})

it('changes a post one step at a time, and never after it was taken away', async () => {
  const { ask, answer, working } = await startOrca()
  ask('q1')()
  await expect.poll(texts).toEqual([WORKING])
  const slow = Promise.withResolvers<void>()
  let edits = 0
  app = (call) => (call === 'edit' && ++edits ? slow.promise : undefined)
  const now = Date.now()
  for (const [text, at] of Object.entries({ Reading: 3_000, Testing: 6_000 })) {
    vi.spyOn(Date, 'now').mockReturnValue(now + at)
    const conversation = { source: 'plugin', externalId: ROOM }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only what is read of such an event.
    working.handle({ kind: 'activity', conversation, text } as ConversationEvent)
  }
  answer('q1')
  await expect.poll(texts).toEqual([WORKING, 'Answer to q1'])
  await settled()
  slow.resolve()
  await settled()
  await expect.poll(texts).toEqual(['Answer to q1'])
  expect(edits).toBe(1)
})

it('gives up after a few tries, until the app connects again', async () => {
  const { ask, answer, working, outbox, connection } = await startOrca()
  ask('q1')()
  await expect.poll(texts).toEqual([WORKING])
  let tries = 0
  app = (call) => (call === 'remove' && ++tries ? Promise.resolve({ kind: 'unknown' }) : undefined)
  answer('q1')
  for (let again = 0; again < 8; again += 1) {
    working.clean(ID)
    await settled()
  }
  expect(tries).toBe(5)
  app = () => undefined
  outbox.connected(ACCOUNT, { ...connection })
  await expect.poll(texts).toEqual(['Answer to q1'])
})

it('takes the sign off each question with its own answer, also after a restart', async () => {
  can = ['busy']
  const { ask, answer, state } = await startOrca()
  const slow = Promise.withResolvers<void>()
  app = (call) => {
    if (call !== 'busy') {
      return undefined
    }
    app = () => undefined
    return slow.promise
  }
  ask('q1')()
  ask('q2')()
  await expect.poll(() => [...signs]).toEqual(['q2'])
  answer('q1')
  await expect.poll(texts).toEqual(['Answer to q1'])
  await settled()
  slow.resolve()
  await settled()
  expect([...signs]).toEqual(['q2'])
  await state.saved()
  const second = await startOrca()
  await settled()
  expect([...signs]).toEqual(['q2'])
  second.answer('q2')
  await expect.poll(() => [...signs]).toEqual([])
  expect(texts()).toEqual(['Answer to q1', 'Answer to q2'])
})

it('takes off a sign that is just being put on when the account goes', async () => {
  can = ['busy']
  const { ask, working, outbox } = await startOrca()
  const slow = Promise.withResolvers<void>()
  app = () => {
    app = () => undefined
    return slow.promise
  }
  ask('q1')()
  const left = working.leave(ID)
  outbox.disconnected(ID)
  await settled()
  slow.resolve()
  await left
  expect([...signs]).toEqual([])
})

/** A press on the "working" post, and the turns that were stopped by it. */
async function stopping({ working }: Awaited<ReturnType<typeof startOrca>>) {
  const stopped: unknown[] = []
  let said: object = { outcome: 'accepted' }
  const seam = {
    cancel: async (
      ...[, { externalId }, , turn]: [unknown, { externalId: string }, string, number]
    ) => {
      stopped.push([externalId, turn])
      return said
    }
  }
  const [post = ''] = shown.keys()
  const press = (more: object = {}, account = ID) =>
    working.stop(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a stop uses only this member.
      seam as never,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only handed on.
      {} as never,
      account,
      { id: 'k1', at: { chat: 'room', message: post }, button: button!, sender: ACCOUNT, ...more }
    )
  return { stopped, press, answers: (next: object) => (said = next) }
}
const turn = (kind: 'turn-started' | 'turn-ended', at: number) =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only what is read of the event.
  ({ kind, at, conversation: { source: 'plugin', externalId: ROOM } }) as ConversationEvent

it('stops only the work that its post shows, and only from there', async () => {
  hasButtons = true
  const orca = await startOrca()
  orca.ask('q1')()
  await expect.poll(texts).toEqual([WORKING])
  const { press, stopped, answers } = await stopping(orca)
  orca.working.handle(turn('turn-started', 7))
  vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 3_000)
  const conversation = { source: 'plugin', externalId: ROOM }
  const activity = { kind: 'activity', conversation, text: 'Testing', turnId: 7 }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only what is read of such an event.
  orca.working.handle(activity as ConversationEvent)
  // In some apps a change without its button would take it away.
  await expect.poll(texts).toEqual(['Testing'])
  expect(await press({}, `${ID}2`)).toEqual({ note: 'No active turn to stop.' })
  await press({ at: { chat: 'other', message: [...shown.keys()][0] } })
  await press({ at: { chat: 'room', message: 'older' } })
  await press({ button: 'stop-abc' })
  expect(stopped).toEqual([])
  expect(await press()).toEqual({ note: 'Stopping…' })
  // One of an older turn that comes late changes nothing.
  orca.working.handle(turn('turn-started', 6))
  expect(await press()).toEqual({ note: 'Stopping…' })
  orca.working.handle(turn('turn-started', 9))
  answers({ outcome: 'refused', reason: 'turn_not_running' })
  expect(await press()).toEqual({ note: 'No active turn to stop.' })
  answers({ outcome: 'unknown', reason: 'writer_failed' })
  expect(await press()).toEqual({ note: expect.stringContaining("Couldn't") })
  expect(stopped).toEqual([7, 7, 9, 9].map((at) => [ROOM, at]))
  orca.answer('q1')
  await expect.poll(texts).toEqual(['Answer to q1'])
  expect(await press()).toEqual({ note: 'No active turn to stop.' })
  expect(stopped).toHaveLength(4)
})

it('stops nothing without knowing which work, and no newer one instead', async () => {
  hasButtons = true
  const orca = await startOrca()
  const handedOver = orca.ask('q1')
  await expect.poll(texts).toEqual([WORKING])
  const { press, stopped, answers } = await stopping(orca)
  expect(await press()).toEqual({ note: expect.stringContaining('cannot be stopped yet') })
  expect(stopped).toEqual([])
  orca.working.handle(turn('turn-started', 7))
  handedOver()
  expect(stopped).toEqual([])
  // While Orca looks, the next work begins.
  answers({ outcome: 'refused', reason: 'turn_not_running' })
  const late = press()
  orca.working.handle(turn('turn-started', 9))
  expect(await late).toEqual({ note: 'No active turn to stop.' })
  expect(stopped).toEqual([[ROOM, 7]])
  orca.working.forget(ID)
  expect(await press()).toEqual({ note: 'No active turn to stop.' })
  expect(stopped).toHaveLength(1)
})

it('shows the post without a button when the app has none or refuses it', async () => {
  const plain = await startOrca()
  plain.ask('q1')()
  await expect.poll(texts).toEqual([WORKING])
  expect(button).toBeUndefined()
  // There a reply to this very post stops it.
  const [[post, text] = []] = [...shown]
  expect(text).toContain('Reply to this message with "stop"')
  const typed = (words: string, to = post, more: object = {}) =>
    plain.working.typed(ROOM, {
      id: 'r1',
      chat: { id: 'room', kind: 'group' },
      sender: { id: 'noor' },
      text: words,
      addressed: 'nobody',
      forwarded: [],
      replyTo: { id: to },
      ...more
    })
  expect(typed('stop', 'q1')).toBeNull()
  for (const words of ['please do not stop', '请不要 stop', 'stop 这个任务', 'stop 1', '1']) {
    expect(typed(words)).toBeNull()
  }
  expect(typed('stop', post, { forwarded: [{ text: 'x' }] })).toBeNull()
  expect(typed('stop', post, { files: [{ id: 'f1' }] })).toBeNull()
  expect(typed('stop', post, { chat: { id: 'other', kind: 'group' } })).toBeNull()
  plain.working.handle(turn('turn-started', 7))
  const { press, stopped } = await stopping(plain)
  expect(await press(typed('Stop!') ?? {})).toEqual({ note: 'Stopping…' })
  expect(stopped).toEqual([[ROOM, 7]])
  await plain.working.leave(ID)
  shown.clear()
  hasButtons = true
  asWorking = ({ buttons }) => (buttons ? { kind: 'never', why: 'refused' } : undefined)
  const { ask } = await startOrca()
  ask('q2')()
  await expect.poll(texts).toEqual([WORKING])
})
