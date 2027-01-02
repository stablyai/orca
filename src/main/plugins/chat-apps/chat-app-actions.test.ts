import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { Bot } from '#shared/bot-types'
import type { BotRequestAsker } from '#shared/bots/access/bot-acts-for'
import {
  readChatSendResult,
  type ChatDone,
  type ChatOutgoing
} from '#shared/plugins/workers/plugin-chat-protocol'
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
let onSend: (post: ChatOutgoing) => ChatDone | Promise<ChatDone>
let app: Pick<PluginChatConnection, 'can' | 'openDirect' | 'find' | 'isMember'>
/** What one account of several finds. */
let findOf: Record<string, () => ChatDone>
let signedOut: string[]
/** Runs while Orca looks who asked. */
let onWhom: () => void
let actions: ChatAppActions
/** Who is in which group, as the app says it. */
let inside: Record<string, string[]>
let whom: BotRequestAsker
let verified: boolean
/** The account's connection, as it comes and goes. */
let connect: (id?: string) => void
let disconnect: (id?: string) => void

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'orca-chat-actions-'))
  state = new ChatAppStateStore(join(folder, 'state.json'))
  sent = []
  inside = {}
  findOf = {}
  signedOut = []
  onWhom = () => undefined
  whom = { kind: 'owner' }
  verified = true
  bot = makeTestBot({
    id: 'bot-1',
    pluginAccounts: [{ id: ID, pluginKey: 'acme.my-app', appName: 'My App', owner: NOOR }],
    members: [listed('ben')]
  })
  app = {
    can: ['isMember'],
    openDirect: async ({ person }) => ({ kind: 'done', chat: `dm-${person}` }),
    find: async () => ({ kind: 'done' }),
    isMember: async ({ person, chat }) => ({
      kind: 'done',
      member: inside[chat]?.includes(person) ?? false
    })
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
  disconnect = (id = ID) => outbox.disconnected(id)
  connect = (id = ID) =>
    outbox.connected(
      { ...account, id },
      {
        ...app,
        me: { id: 'scout' },
        limits: { text: { max: 4_000, countIn: 'characters' }, writesFirst: true },
        start: () => undefined,
        edit: nothing,
        remove: nothing,
        busy: nothing,
        download: nothing,
        history: nothing,
        openDirect: (...asked) => app.openDirect(...asked),
        find: async (...asked) => {
          const said = readChatSendResult(findOf[id]?.() ?? (await app.find(...asked)))
          return said.kind === 'moved' ? { kind: 'unknown' } : said
        },
        isMember: (...asked) => app.isMember(...asked),
        gone: new AbortController().signal,
        close: async () => undefined,
        send: async (post) => {
          sent.push(post)
          return onSend(post)
        }
      }
    )
  onSend = () => ({ kind: 'done', id: `p${sent.length}` })
  connect()
  actions = new ChatAppActions({
    state,
    outbox,
    bot: () => bot,
    comesBack: (id) => !signedOut.includes(id)
  })
})
afterEach(() => {
  state.close()
  rmSync(folder, { recursive: true, force: true })
})

const setCan = (...can: string[]) => app.can.splice(0, Infinity, ...can)

async function answerTo(
  verb: 'find' | 'post',
  ref?: string,
  waking?: string,
  text = 'The build is done.'
) {
  const wakingTarget: LocalActionContext['wakingTarget'] = waking
    ? {
        key: { source: 'plugin', externalId: waking },
        turnId: null,
        worktreeId: 'w',
        place: 'My App'
      }
    : null
  return actions.act(
    { verb, ref, args: verb === 'post' ? { text } : {} },
    {
      bot,
      runtime: { parts: { bots: {} } },
      wakingTarget,
      readIsFor: async () => {
        onWhom()
        return whom
      },
      verified
    }
  )
}
async function act(...asked: Parameters<typeof answerTo>) {
  const answer = await answerTo(...asked)
  return answer.ok ? answer.result : answer.refusal
}
const refs = async (query?: string) => {
  const found = await act('find', query)
  return typeof found === 'object' && Array.isArray(found.matches)
    ? found.matches.map(({ ref }) => String(ref).replace(`plugin:${ID}:`, ''))
    : found
}
const group = (id: string, name?: string) => state.isGroup(ID, { id, kind: 'group', name })
const direct = (id: string, person: string) => {
  state.isGroup(ID, { id, kind: 'direct' })
  return state.isWith(ID, id, person)
}
const chats = () => sent.map(({ chat }) => chat)

// A report about the owner's work must not reach a group that somebody else added the bot to.
it('posts only to groups that the owner is in or chose, whatever the app finds', async () => {
  group('garden', 'Garden')
  group('strangers', 'Strangers')
  inside = { garden: ['noor'], new: ['noor'] }
  setCan('isMember', 'find')
  const chat = (id: string) => ({ id, kind: 'group' as const, name: `Launch ${id}` })
  app.find = async () => ({ kind: 'done', chats: [chat('new'), chat('strangers')] })
  expect(await refs('launch')).toEqual(['new:group'])
  const target = { label: 'Launch new (group, My App)' }
  expect(await act('post', `plugin:${ID}:new:group`)).toMatchObject({ target })
  expect(await act('post', 'Launch new')).toMatchObject({ target })
  expect(await act('post', 'Launch strangers')).toBe('no_permission')
  expect(await act('post', 'Garden')).toMatchObject({ target: { label: 'Garden (group, My App)' } })
  expect(await act('post', 'Strangers')).toBe('no_permission')
  expect(await act('post', `plugin:${ID}:strangers:thread/t1`)).toBe('no_permission')
  expect(await act('post', `plugin:${ID}:eve:person`)).toBe('refused')
  app.isMember = async () => ({ kind: 'unknown' })
  expect(await act('post', 'Garden')).toBe('failed')
  // Who was seen there may have left long ago, and a tag proves nothing at all.
  setCan()
  state.metIn(ID, 'garden', NOOR)
  expect(await act('post', 'Garden')).toBe('no_permission')
  bot.members = [listed('strangers', 'group')]
  expect(await act('post', 'Strangers')).toMatchObject({ target: {} })
  expect(chats()).toEqual(['new', 'new', 'garden', 'strangers'])
})

// Else a post meant for one of two groups of the same name goes to the other without a question.
it('does not post by name while it cannot tell whether another place has that name', async () => {
  group('garden', 'Garden')
  group('garden-2', 'Garden')
  inside = { garden: ['noor'], 'garden-2': ['noor'], new: ['noor'] }
  expect(await act('post', 'Garden')).toBe('ambiguous')
  const { isMember } = app
  app.isMember = async (asked, signal) =>
    asked.chat === 'garden' ? { kind: 'unknown' } : isMember(asked, signal)
  expect(await act('post', 'Garden')).toBe('failed')
  app.isMember = async (asked, signal) => {
    if (asked.chat === 'garden') {
      throw new Error('the plugin stopped')
    }
    return isMember(asked, signal)
  }
  expect(await act('post', 'Garden')).toBe('failed')
  expect(chats()).toEqual([])
  // A ref names one place, and a group that is surely closed is no choice.
  expect(await act('post', `plugin:${ID}:garden-2:group`)).toMatchObject({ target: {} })
  inside.garden = []
  app.isMember = isMember
  expect(await act('post', 'Garden')).toMatchObject({ target: {} })
  expect(chats()).toEqual(['garden-2', 'garden-2'])
})

// Else a post meant for a closed group goes to an open one whose name only looks the same.
it('posts to a place that only looks like the written name when no other one does', async () => {
  group('ops-brackets', '[Ops]')
  group('ops-plain', 'Ops')
  inside = { 'ops-plain': ['noor'], team: ['noor'] }
  expect(await act('post', '[Ops]')).toBe('no_permission')
  expect(chats()).toEqual([])
  expect(await act('post', 'Ops')).toMatchObject({ target: {} })
  inside = { 'ops-brackets': ['noor'], team: ['noor'] }
  expect(await act('post', 'Ops')).toBe('no_permission')
  inside['ops-plain'] = ['noor']
  expect(await act('post', 'Ops')).toBe('ambiguous')
  expect(await act('post', '[Ops]')).toMatchObject({ target: {} })
  group('team', '[Te\u200bam]')
  expect(await act('post', 'Team')).toMatchObject({ target: {} })
  group('team-2', '[Team]')
  inside['team-2'] = ['noor']
  expect(await act('post', 'Team')).toBe('ambiguous')
  expect(chats()).toEqual(['ops-plain', 'ops-brackets', 'team'])
})

// Else a post meant for a group that Orca does not know goes to one whose name only looks the same.
it('takes a written name that lists never show for no other place', async () => {
  group('ops', 'Ops')
  group('launch', 'Launch team')
  inside = { ops: ['noor'], launch: ['noor'] }
  const refused = await answerTo('post', '[Ops]')
  expect(refused).toMatchObject({ refusal: 'refused' })
  expect(refused).toMatchObject({ message: expect.stringContaining('may not post to "[Ops]"') })
  expect(await act('post', 'O\u200bps')).toBe('refused')
  expect(await act('post', '[Launch  team]')).toBe('refused')
  expect(chats()).toEqual([])
  expect(await act('post', 'Launch  team')).toMatchObject({ target: {} })
  group('launch-2', 'Launch\u00a0team')
  inside['launch-2'] = ['noor']
  expect(await act('post', 'Launch  team')).toBe('ambiguous')
  expect(chats()).toEqual(['launch'])
})

/** A second account of the bot; each answers for itself. */
function twoAccounts(answers: Record<string, () => ChatDone>) {
  const other = `${ID}-2`
  bot.pluginAccounts = [...bot.pluginAccounts!, { ...bot.pluginAccounts![0]!, id: other }]
  setCan('isMember', 'find')
  findOf = { [ID]: () => answers.first!(), [other]: () => answers.second!() }
  connect()
  connect(other)
  return other
}
const newGroup = (): ChatDone => ({
  kind: 'done',
  chats: [{ id: 'new', kind: 'group', name: 'New' }]
})

// Else one account answers for both, and the post goes to the wrong group of that name.
it('posts by name only once every account has said which groups it knows', async () => {
  inside = { new: ['noor'] }
  const answers = { first: newGroup, second: (): ChatDone => ({ kind: 'unknown' }) }
  const other = twoAccounts(answers)
  expect(await act('post', 'New')).toBe('failed')
  // What Orca hears of a group meanwhile says nothing about the other account.
  group('new', 'New')
  expect(await act('post', 'New')).toBe('failed')
  answers.second = () => ({ kind: 'later' })
  expect(await act('post', 'New')).toBe('failed')
  answers.second = newGroup
  expect(await act('post', 'New')).toBe('ambiguous')
  disconnect(other)
  expect(await act('post', 'New')).toBe('failed')
  expect(chats()).toEqual([])
  // Neither a ref nor the owner needs the other account.
  direct('dm-1', 'noor')
  expect(await act('post', `plugin:${ID}:new:group`)).toMatchObject({ target: {} })
  expect(await act('post', 'owner')).toMatchObject({ target: {} })
  // An app that never lets the bot look says nothing about the others.
  connect(other)
  answers.second = () => ({ kind: 'never', why: 'refused' })
  expect(await act('post', 'New')).toMatchObject({ target: {} })
})

it('does not wait for a signed out account, but knows the groups it had', async () => {
  inside = { new: ['noor'] }
  const other = twoAccounts({ first: newGroup, second: newGroup })
  disconnect(other)
  expect(await act('post', 'New')).toBe('failed')
  signedOut = [other]
  expect(await act('post', 'New')).toMatchObject({ target: {} })
  state.isGroup(other, { id: 'old', kind: 'group', name: 'New' })
  expect(await act('post', 'New')).toBe('ambiguous')
  expect(await act('post', `plugin:${ID}:new:group`)).toMatchObject({ target: {} })
  expect(chats()).toEqual(['new', 'new'])
  group('solo', 'Solo')
  inside.solo = ['noor']
  state.isGroup(other, { id: 'old-solo', kind: 'group', name: '[Solo]' })
  expect(await act('post', 'Solo')).toBe('ambiguous')
  expect(chats()).toEqual(['new', 'new'])
})

// Else the post goes to the group of another account whose name only looks the same.
it('counts the groups that an account only found by a search', async () => {
  inside = { brackets: ['noor'] }
  const found = (): ChatDone => ({
    kind: 'done',
    chats: [{ id: 'found', kind: 'group', name: 'Solo' }]
  })
  const answers = { first: (): ChatDone => ({ kind: 'done' }), second: found }
  const other = twoAccounts(answers)
  group('brackets', '[Solo]')
  await act('find', 'Solo')
  answers.second = () => ({ kind: 'never', why: 'refused' })
  expect(await act('post', 'Solo')).toBe('refused')
  disconnect(other)
  signedOut = [other]
  expect(await act('post', 'Solo')).toBe('ambiguous')
  expect(chats()).toEqual([])
  expect(await act('post', '[Solo]')).toMatchObject({ target: {} })
})

it('does not wait for an account whose groups the one who asked cannot reach', async () => {
  inside = { new: ['noor', 'ben'] }
  twoAccounts({ first: newGroup, second: () => ({ kind: 'unknown' }) })
  whom = { kind: 'person', source: 'plugin', userId: 'ben', workspaceId: ID, role: 'member' }
  expect(await act('post', 'New')).toMatchObject({ target: {} })
  expect(chats()).toEqual(['new'])
})

it('takes no look-alike for a group of an account that the one who asked cannot reach', async () => {
  inside = { ours: ['noor', 'ben'] }
  const other = twoAccounts({ first: () => ({ kind: 'done' }), second: () => ({ kind: 'done' }) })
  group('ours', '[New]')
  whom = { kind: 'person', source: 'plugin', userId: 'ben', workspaceId: ID, role: 'member' }
  expect(await act('post', 'New')).toMatchObject({ target: {} })
  state.isGroup(other, { id: 'theirs', kind: 'group', name: 'New' })
  expect(await act('post', 'New')).toBe('refused')
  expect(chats()).toEqual(['ours'])
})

// Else the ones that were never looked at make the first look like the only one.
it('does not post by name when more places have it than can be looked at', async () => {
  for (let nth = 0; nth <= 50; nth += 1) {
    group(`launch-${nth}`, 'Launch')
  }
  inside = { 'launch-0': ['noor'], 'launch-50': ['noor'] }
  expect(await act('post', 'Launch')).toBe('ambiguous')
  // The app itself names 50 at most.
  setCan('isMember', 'find')
  const found = (nth: number) => ({ id: `n${nth}`, kind: 'group' as const, name: `New ${nth}` })
  app.find = async () => ({ kind: 'done', chats: Array.from({ length: 50 }, (_, n) => found(n)) })
  inside = { n1: ['noor'] }
  expect(await act('post', 'New 1')).toBe('ambiguous')
  // One that Orca cannot read may be the other place.
  app.find = async () => ({ kind: 'done', chats: [found(1), { ...found(2), id: '' }] })
  expect(await act('post', 'New 1')).toBe('ambiguous')
  expect(chats()).toEqual([])
  app.find = async () => ({ kind: 'done', chats: [found(1), found(2)] })
  expect(await act('post', 'New 1')).toMatchObject({ target: {} })
})

it('knows of an account that connects while Orca looks who asked', async () => {
  inside = { new: ['noor'] }
  const other = twoAccounts({ first: newGroup, second: newGroup })
  disconnect(other)
  onWhom = () => connect(other)
  expect(await act('post', 'New')).toBe('ambiguous')
  expect(chats()).toEqual([])
})

// Else whoever may ask learns the names of the owner's groups, and writes into them.
it('reaches for somebody who may only ask no group that they are not in', async () => {
  for (const [id, people] of Object.entries({
    room1: ['noor', 'ben'],
    room2: ['noor'],
    room3: ['ben'],
    room4: []
  })) {
    group(id, 'Launch')
    inside[id] = people
  }
  bot.members = [listed('ben'), listed('room4', 'group')]
  setCan('isMember', 'openDirect')
  expect(await refs('launch')).toEqual(['room4:group', 'room2:group', 'room1:group'])
  whom = { kind: 'person', source: 'plugin', userId: 'ben', workspaceId: ID, role: 'member' }
  expect(await refs('launch')).toEqual(['room1:group'])
  expect(await act('post', 'launch')).toMatchObject({ target: {} })
  expect(chats()).toEqual(['room1'])
  const outside = await answerTo('post', `plugin:${ID}:room2:group`)
  const nowhere = await answerTo('post', `plugin:${ID}:room9:group`)
  const message = (answer: typeof outside) => (answer.ok ? '' : answer.message)
  expect(message(outside).replace('room2', 'room9')).toBe(message(nowhere))
  expect(message(outside)).not.toContain('Launch')
  for (const other of [
    { ...whom, workspaceId: 'acme.my-app/my-app/other/scout' },
    { ...whom, source: 'slack' as const },
    { kind: 'unknown' as const }
  ]) {
    whom = other
    expect(await refs('launch')).toEqual([])
    expect(await refs()).toEqual(['noor:person', 'ben:person'])
  }
  // Another program that says it is this chat reaches no more than those.
  whom = { kind: 'owner' }
  verified = false
  expect(await refs('launch')).toEqual([])
  verified = true
  // The owner hears what to do about it.
  app.isMember = async () => ({ kind: 'never', why: 'refused' })
  expect(message(await answerTo('post', `plugin:${ID}:room2:group`))).toContain('not in Launch')
})

it('writes to the owner and to who may ask, and never into a chat that is not theirs alone', async () => {
  expect(await act('post', 'owner')).toBe('refused')
  expect(await refs()).toEqual([])
  // A group stays one, also when there is no room to write it down.
  group('room')
  expect(direct('room', 'noor')).toBe(false)
  expect(state.isWith(ID, 'unknown', 'noor')).toBe(false)
  direct('dm-1', 'noor')
  state.met(ID, { ...NOOR, handle: '@noor' }, 'dm-1')
  // Ben tags the owner in his own chat: it stays his.
  direct('dm-2', 'ben')
  state.metIn(ID, 'dm-2', NOOR)
  expect(state.isWith(ID, 'dm-2', 'noor')).toBe(false)
  expect(await act('post', '@noor')).toMatchObject({ target: { ref: `plugin:${ID}:dm-1:direct` } })
  expect(await actions.ownerPlace(bot, true)).toMatchObject({ externalId: `${ID}:dm-1:direct` })
  bot.members = [listed('eve')]
  expect(await act('post', 'eve')).toBe('refused')
  setCan('openDirect')
  group('dm-eve')
  expect(await act('post', 'eve')).toBe('refused')
  app.openDirect = async () => ({ kind: 'done', chat: 'dm-1' })
  expect(await act('post', 'eve')).toBe('refused')
  app.openDirect = async () => ({ kind: 'never', why: 'refused' })
  expect(await act('post', 'eve')).toBe('refused')
  app.openDirect = async ({ person }) => ({ kind: 'done', chat: `chat-${person}` })
  expect(await act('post', 'eve')).toMatchObject({ target: { label: 'eve (My App)' } })
  bot.members = []
  expect(await act('post', 'eve')).toBe('refused')
  expect(await act('post', `plugin:${ID}:chat-eve:direct`)).toBe('refused')
  expect(chats()).toEqual(['dm-1', 'chat-eve'])
})

it('opens a chat with the owner only for a post', async () => {
  setCan('openDirect')
  expect(await actions.ownerPlace(bot, false)).toBeNull()
  expect(await actions.ownerPlace(bot, true)).toMatchObject({ externalId: `${ID}:dm-noor:direct` })
  expect(await actions.ownerPlace(bot, false)).toMatchObject({ lastUsedAt: 0 })
})

it.each(['workspace', '%ZZ:group', ':group', 'room:thread', 'room:bogus', 'room:group/5'])(
  'takes %s for no place',
  async (place) => {
    group('workspace')
    inside = { workspace: ['noor'], room: ['noor'] }
    expect(await act('post', `plugin:${ID}:${place}`)).toBe('invalid_args')
    expect(sent).toEqual([])
  }
)

// What allowed a post can be gone by the time it is its turn.
it('checks again right before each post goes, and says what has arrived of a long one', async () => {
  group('room', 'Launch')
  bot.members = [listed('room', 'group')]
  const long = `${'a'.repeat(3_000)}\n\n${'b'.repeat(3_000)}`
  onSend = () => {
    bot = { ...bot, members: [] }
    return { kind: 'done', id: 'p1' }
  }
  const answer = await answerTo('post', 'Launch', undefined, long)
  expect(answer).toMatchObject({ ok: false, refusal: 'post_uncertain' })
  expect(answer.ok ? '' : answer.message).toMatch(/first 1 of its messages arrived/)
  expect(sent).toHaveLength(1)

  // Signed in again meanwhile: the new connection knows nothing of the check.
  inside = { room: ['noor'] }
  app.isMember = async () => {
    disconnect()
    connect()
    return { kind: 'done', member: true }
  }
  expect(await act('post', 'Launch')).toBe('rate_limited')
  expect(sent).toHaveLength(1)
})

it('takes a post back whose group was taken off the list while it moved', async () => {
  group('room', 'Launch')
  bot.members = [listed('room', 'group')]
  onSend = () => {
    // Off the list at the same moment, and the app names the new id.
    bot = { ...bot, members: [] }
    state.moved(ID, 'room', 'big')
    return { kind: 'done', id: 'p1' }
  }
  const long = `${'a'.repeat(3_000)}\n\n${'b'.repeat(3_000)}`
  expect(await act('post', 'Launch', undefined, long)).toBe('post_uncertain')
  expect(chats()).toEqual(['room'])

  // Out of a thread that is gone it would go into the group itself.
  bot.members = [listed('big', 'group')]
  onSend = () => {
    bot = { ...bot, members: [] }
    return { kind: 'never', why: 'gone' }
  }
  expect(await act('post', `plugin:${ID}:big:thread/t1`)).toBe('rate_limited')
  expect(chats()).toEqual(['room', 'big'])
})

it('says why the app refused a post, and not what was in it', async () => {
  group('room', 'Launch')
  bot.members = [listed('room', 'group')]
  onSend = () => ({ kind: 'never', why: 'refused', text: 'the group is closed' })
  const answer = await answerTo('post', 'Launch')
  expect(answer.ok ? '' : answer.message).toContain('the group is closed')
  expect(JSON.stringify(answer)).not.toContain('The build')
})

it('answers in the conversation that woke it, and finds a moved group under each of its ids', async () => {
  group('room', 'Launch')
  inside = { room: ['noor'], big: ['noor'] }
  const chain = `${ID}:room:reply/5`
  state.take(ID, 'room', '6', chain, 1_800_000_000_000)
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
  // The app says so only when it is asked who is in the group.
  const { isMember } = app
  app.isMember = async (asked, signal) =>
    asked.chat === 'room' && state.moved(ID, 'room', 'big')
      ? { kind: 'never', why: 'gone' }
      : isMember(asked, signal)
  await act('post', `plugin:${ID}:room:group`)
  await act('post', 'launch')
  expect(chats()).toEqual(['room', 'big', 'big'])
  expect(await refs()).toEqual(['big:group'])
})

// Else a report for one person goes to whoever joined their chat.
it('closes a chat of two that a search calls a group, and never opens it again', async () => {
  setCan('find', 'openDirect', 'isMember')
  inside = { 'dm-noor': ['noor'] }
  expect(await act('post', 'owner')).toMatchObject({
    target: { ref: `plugin:${ID}:dm-noor:direct` }
  })
  app.find = async () => ({
    kind: 'done',
    chats: [{ id: 'dm-noor', kind: 'group', name: 'Launch' }]
  })
  expect(await refs('launch')).toEqual([])
  expect(state.isClosed(ID, 'dm-noor')).toBe(true)
  await answerTo('post', 'owner')
  await answerTo('post', `plugin:${ID}:dm-noor:group`)
  expect(sent).toHaveLength(1)
})
