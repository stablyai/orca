import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { Bot } from '#shared/bot-types'
import type { ChatDone, ChatOutgoing } from '#shared/plugins/workers/plugin-chat-protocol'
import { makeTestBot } from '../../bots/core/bot.test-fixture'
import type { LocalActionContext } from '../../local-connectors/chat-actions'
import type { PluginChatConnection } from '../workers/parent-process/plugin-worker-chat-connections'
import { ChatAppActions } from './chat-app-actions'
import { ChatAppOutbox } from './chat-app-outbox'
import { ChatAppStateStore } from './chat-app-state-store'

const ID = 'acme.my-app/my-app/chat.example.com/scout'
const NOOR = { id: 'noor', name: 'Noor' }
const listed = (id: string, kind?: 'group') =>
  ({ id, name: id, source: 'plugin', workspaceId: ID, ...(kind ? { kind } : {}) }) as const

let folder: string
let state: ChatAppStateStore
let bot: Bot
let sent: ChatOutgoing[]
let app: Pick<PluginChatConnection, 'can' | 'openDirect' | 'find' | 'canSee'>
let actions: ChatAppActions
/** The groups that the app says the owner is in. */
let ownerIn: string[]

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'orca-chat-actions-'))
  state = new ChatAppStateStore(join(folder, 'state.json'))
  sent = []
  ownerIn = []
  bot = makeTestBot({
    id: 'bot-1',
    pluginAccounts: [{ id: ID, pluginKey: 'acme.my-app', appName: 'My App', owner: NOOR }],
    members: [listed('ben')]
  })
  app = {
    can: ['canSee'],
    openDirect: async (person) => ({ kind: 'done', chat: `dm-${person}` }),
    find: async () => ({ kind: 'done' }),
    canSee: async (_person, chat) => ({ kind: 'done', sees: ownerIn.includes(chat) })
  }
  const outbox = new ChatAppOutbox({
    state,
    bot: () => bot,
    journal: async () => null,
    tellOwner: () => undefined,
    drained: () => undefined
  })
  const account = {
    id: ID,
    binding: 'b',
    botId: 'bot-1',
    appName: 'My App',
    me: 'scout',
    owner: ''
  }
  const nothing = async (): Promise<ChatDone> => ({ kind: 'unknown' })
  outbox.connected(account, {
    ...app,
    me: { id: 'scout' },
    limits: { text: { max: 4_000, countIn: 'characters' }, writesFirst: true },
    start: () => undefined,
    edit: nothing,
    remove: nothing,
    busy: nothing,
    download: nothing,
    history: nothing,
    get can() {
      return app.can
    },
    openDirect: (...asked) => app.openDirect(...asked),
    find: (...asked) => app.find(...asked),
    canSee: (...asked) => app.canSee(...asked),
    gone: new AbortController().signal,
    close: async () => undefined,
    send: async (post) => {
      sent.push(post)
      return { kind: 'done', id: `p${sent.length}` }
    }
  })
  actions = new ChatAppActions({ state, outbox })
})
afterEach(() => {
  state.close()
  rmSync(folder, { recursive: true, force: true })
})

async function act(verb: 'find' | 'post', ref?: string, waking?: string) {
  const wakingTarget: LocalActionContext['wakingTarget'] = waking
    ? {
        key: { source: 'plugin', externalId: waking },
        turnId: null,
        worktreeId: 'w',
        place: 'My App'
      }
    : null
  const answer = await actions.act(
    { verb, ref, args: verb === 'post' ? { text: 'The build is done.' } : {} },
    { bot, runtime: {}, wakingTarget }
  )
  return answer.ok ? answer.result : answer.refusal
}
const refs = async (query?: string) => {
  const found = await act('find', query)
  return typeof found === 'object' && Array.isArray(found.matches)
    ? found.matches.map(({ ref }) => String(ref).replace(`plugin:${ID}:`, ''))
    : found
}
const group = (id: string, name?: string) => state.isGroup(ID, { id, kind: 'group', name })
const chats = () => sent.map(({ chat }) => chat)

// A report about the owner's work must not reach a group that somebody else added the bot to.
it('posts only to groups that the owner is in or chose, whatever the app finds', async () => {
  group('garden', 'Garden')
  group('strangers', 'Strangers')
  ownerIn = ['garden', 'new']
  app.can = ['canSee', 'find']
  const chat = (id: string) => ({ id, kind: 'group' as const, name: `Launch ${id}` })
  app.find = async () => ({
    kind: 'done',
    people: [{ id: 'eve', name: 'Launch Eve' }],
    chats: [chat('new'), chat('strangers')]
  })
  expect(await refs('launch')).toEqual(['new:group'])
  expect(await act('post', 'Garden')).toMatchObject({ target: { label: 'Garden (group, My App)' } })
  expect(await act('post', 'Strangers')).toBe('no_permission')
  expect(await act('post', `plugin:${ID}:strangers:thread/t1`)).toBe('no_permission')
  expect(await act('post', `plugin:${ID}:eve:person`)).toBe('refused')
  app.canSee = async () => ({ kind: 'unknown' })
  expect(await act('post', 'Garden')).toBe('failed')
  // Without the call Orca goes by who wrote there.
  app.can = []
  expect(await act('post', 'Garden')).toBe('no_permission')
  state.metIn(ID, 'garden', NOOR)
  expect(await act('post', 'Garden')).toMatchObject({ target: {} })
  bot.members = [listed('strangers', 'group')]
  expect(await act('post', 'Strangers')).toMatchObject({ target: {} })
  expect(chats()).toEqual(['garden', 'garden', 'strangers'])
})

it('writes to the owner and to who may ask, and never into a chat that is not theirs alone', async () => {
  expect(await act('post', 'owner')).toBe('refused')
  expect(await refs()).toEqual([])
  state.isGroup(ID, { id: 'dm-1', kind: 'direct' })
  state.met(ID, { ...NOOR, handle: '@noor' }, 'dm-1')
  expect(await act('post', '@noor')).toMatchObject({ target: { ref: `plugin:${ID}:dm-1:direct` } })
  expect(await act('post', 'Ben')).toBe('refused')
  app.can = ['openDirect']
  group('dm-ben')
  expect(await act('post', 'ben')).toBe('refused')
  app.openDirect = async (person) => ({ kind: 'done', chat: `chat-${person}` })
  expect(await act('post', 'ben')).toMatchObject({ target: { label: 'ben (My App)' } })
  bot.members = []
  expect(await act('post', 'ben')).toBe('refused')
  expect(await act('post', `plugin:${ID}:chat-ben:direct`)).toBe('refused')
  expect(chats()).toEqual(['dm-1', 'chat-ben'])
  expect(await actions.ownerPlace(bot)).toMatchObject({ externalId: `${ID}:dm-1:direct` })
})

it('answers in the conversation that woke it, and finds a moved group under each of its ids', async () => {
  group('room', 'Launch')
  ownerIn = ['room', 'big']
  const chain = `${ID}:room:reply/5`
  state.take(ID, 'room', '6', chain, Date.now())
  state.threadOpened(ID, 'room', 't9', chain)
  for (const place of ['room:reply/5', 'room:reply/6', 'room:thread/t9']) {
    expect(await act('post', `plugin:${ID}:${place}`, chain)).toBe('use_reply')
  }
  expect(sent).toEqual([])
  expect(await act('post', `plugin:${ID}:room:reply/6`)).toMatchObject({
    target: { ref: `plugin:${ID}:room:reply/p1` }
  })
  expect(sent[0]).toMatchObject({ chat: 'room', replyTo: '6' })
  // Whoever answers that post goes on in the same conversation.
  expect(state.chainOf(ID, 'room', 'p1')).toBe(chain)
  state.moved(ID, 'room', 'big')
  await act('post', `plugin:${ID}:room:group`)
  await act('post', 'launch')
  expect(chats()).toEqual(['room', 'big', 'big'])
  expect(await refs()).toEqual(['big:group'])
})
