import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { ChatSendResult } from '#shared/plugins/workers/plugin-chat-protocol'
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
/** How many posts were taken away. */
let gone: number
let can: string[]
/** Before the app takes a post, a change or a removal. */
let app: (call: 'send' | 'edit' | 'remove') => Promise<ChatSendResult | void> | void
let quit: () => void
let clock: number

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'orca-chat-working-'))
  saved = makeFakeJournal()
  shown = new Map()
  gone = 0
  clock = 1_800_000_000_000
  can = ['edit', 'remove']
  app = () => undefined
  quit = () => undefined
})
afterEach(() => {
  quit()
  rmSync(folder, { recursive: true, force: true })
})

async function startOrca() {
  quit()
  const state = new ChatAppStateStore(join(folder, 'state.json'))
  await state.ready()
  const journal = async () => saved.journal
  const outbox: ChatAppOutbox = new ChatAppOutbox({
    state,
    bot: () => undefined,
    journal,
    tellOwner: () => undefined,
    answered: (externalId, ids) => working.answered(externalId, ids),
    drained: (account) => working.sweep(account)
  })
  const working = new ChatAppWorkingPosts({ state, outbox, journal, now: () => clock })
  const connection: PluginChatConnection = {
    me: { id: 'scout' },
    can,
    limits: { text: { max: 4_000, countIn: 'characters' } },
    start: () => undefined,
    close: async () => undefined,
    send: async ({ id, text }) => {
      const said = await app('send')
      shown.set(id, text)
      return said ?? { kind: 'done', id }
    },
    edit: async ({ message }, { text }) => {
      const said = await app('edit')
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
    }
  }
  const connect = () => outbox.connected(ACCOUNT, connection)
  connect()
  quit = () => {
    working.forget()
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
    return working.begin(ID, ROOM, `room/${message}`, message)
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
  return { state, outbox, working, connect, ask, answer }
}
const texts = () => [...shown.values()]
const WORKING = 'Working on it…'

it('shows one post for two questions, until both are answered', async () => {
  const { ask, answer } = await startOrca()
  app = (call) => (call === 'remove' ? new Promise((resolve) => setTimeout(resolve, 5)) : undefined)
  ask('q1')(true)
  ask('q2')(true)
  await expect.poll(texts).toEqual([WORKING])
  answer('q1')
  await expect.poll(texts).toEqual([WORKING, 'Answer to q1'])
  await new Promise((resolve) => setTimeout(resolve, 20))
  expect(texts()).toEqual([WORKING, 'Answer to q1'])
  answer('q2')
  await expect.poll(texts).toEqual(['Answer to q1', 'Answer to q2'])
  await new Promise((resolve) => setTimeout(resolve, 20))
  expect(gone).toBe(1)
})

it('takes the post away also when the answer is there before it', async () => {
  const slow = Promise.withResolvers<void>()
  const { ask, answer } = await startOrca()
  app = () => slow.promise
  ask('q1')(true)
  answer('q1')
  await new Promise((resolve) => setTimeout(resolve, 20))
  slow.resolve()
  await expect.poll(texts).toEqual(['Answer to q1'])
})

it('leaves no post of a question that the chat did not take', async () => {
  const slow = Promise.withResolvers<void>()
  const { ask } = await startOrca()
  app = (call) => (call === 'send' ? slow.promise : undefined)
  ask('q1')(false)
  slow.resolve()
  await expect.poll(() => gone).toBe(1)
  expect(texts()).toEqual([])
})

it.each(['turn-ended', 'unlinked'])('leaves no post after %s without an answer', async (kind) => {
  const { ask, working } = await startOrca()
  ask('q1')(true)
  await expect.poll(texts).toEqual([WORKING])
  saved.rows.length = 0
  const conversation = { source: 'plugin', externalId: ROOM }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only what is read of such an event.
  working.handle({ kind, conversation } as ConversationEvent)
  await expect.poll(texts).toEqual([])
})

it('says what the assistant does as plain words that ring nobody', async () => {
  const { ask, working } = await startOrca()
  ask('q1')(true)
  await expect.poll(texts).toEqual([WORKING])
  clock += 3_000
  const conversation = { source: 'plugin', externalId: ROOM }
  const text = 'Reading *a*.ts for @all'
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only what is read of such an event.
  working.handle({ kind: 'activity', conversation, text } as ConversationEvent)
  await expect.poll(texts).toEqual(['Reading \\*a\\*.ts for @\u200ball'])
})

it('takes away after a restart what the last run left, but not what is still worked on', async () => {
  const first = await startOrca()
  first.ask('q1')(true)
  await expect.poll(texts).toEqual([WORKING])
  await expect.poll(() => first.state.workingPosts(ID)).toHaveLength(1)
  await first.state.saved()
  const second = await startOrca()
  await new Promise((resolve) => setTimeout(resolve, 20))
  expect(texts()).toEqual([WORKING])
  second.answer('q1')
  await expect.poll(texts).toEqual(['Answer to q1'])
})

it('tries again to take a post away when the app says later', async () => {
  const { ask, answer, connect } = await startOrca()
  ask('q1')(true)
  await expect.poll(texts).toEqual([WORKING])
  app = (call) => (call === 'remove' ? Promise.resolve({ kind: 'later' }) : undefined)
  answer('q1')
  await expect.poll(texts).toEqual([WORKING, 'Answer to q1'])
  app = () => undefined
  connect()
  await expect.poll(texts).toEqual(['Answer to q1'])
})

it('says that it is over in an app that cannot take a post away, and posts none without edit', async () => {
  can = ['remove']
  const { ask: askThere } = await startOrca()
  askThere('q0')(true)
  await new Promise((resolve) => setTimeout(resolve, 20))
  expect(texts()).toEqual([])
  can = ['edit']
  const { ask, answer } = await startOrca()
  ask('q1')(true)
  await expect.poll(texts).toEqual([WORKING])
  answer('q1')
  await expect.poll(texts).toEqual(['Done.', 'Answer to q1'])
})
