import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { UNSET_BOT_SESSION_HOOKS } from '../../../../../bots/chats/bot-session-hooks-unset'
import { teamShareIdPrefix } from '#shared/bots/sharing/bot-share-role'
import type { BotWishPage } from '#shared/bots/wishes/bot-wish'
import { makeTestBot } from '../../../../../bots/core/bot.test-fixture'
import { createBotMemoryRecord } from '../../../../../bots/soul-memory/bot-memory-record'
import {
  botMemoryHistoryFiles,
  createBotMemoryHistory
} from '../../../../../bots/soul-memory/bot-memory-history'
import { BotShareRoles, TEAM_UNREAD_PAUSE_MS } from '../../../../../bots/team-share/bot-share-roles'
import { tellBotWish } from '../../../../../bots/wishes/bot-wish-mail'
import { BotSoulRecord } from '../../../../../bots/soul-memory/bot-soul-record'
import {
  BotWishStore,
  type BotWishAudit,
  type StoredWish
} from '../../../../../bots/wishes/bot-wish-store'
import { BotWishes } from '../../../../../bots/wishes/bot-wishes'
import { botHomeFolder, localBotHomeFilesystem } from '../../../../../bots/workspaces/bot-home'
import type { RpcContext } from '../../../core'
import { BOT_WISH_METHODS } from './bots-wishes'

const reach = vi.hoisted((): { kind: string } => ({ kind: 'reachable' }))
vi.mock('../chats/chat-reach', () => ({
  botChatMailReachNow: (_runtime: unknown, _bot: unknown, id: string) => ({
    kind: reach.kind,
    title: null,
    sessionId: id
  })
}))

const writers = vi.hoisted((): { wrote: unknown[] } => ({ wrote: [] }))
vi.mock('../access/write-turn', () => ({
  readBotWriteTurn: async () => ({
    bot: BOT,
    turn: { wrote: writers.wrote, askers: writers.wrote, onlyPeopleWrote: true, turnItemId: 't1' },
    inConversation: false
  })
}))
vi.mock('../../../../../bots/chats/bot-chat-session', async (original) => ({
  ...(await original<object>()),
  requireStructuredHost: async () => ({
    currentWork: async () => ({ activeTurn: () => ({ item: { itemId: 't1' } }) })
  })
}))

const owner = vi.hoisted((): { name: string | null } => ({ name: null }))
vi.mock('../../../../../bots/team-share/bot-share-scoped-view', async (original) => ({
  ...(await original<object>()),
  hostOwnerName: () => owner.name
}))

const NOW = Date.UTC(2026, 11, 30)
const [BEN, LEA, ROSA] = ['ben', 'lea', 'rosa']
const share = (accountId: string, name: string, byHand = false) => ({
  kind: 'account' as const,
  shareId: byHand ? `share-${accountId}` : `${teamShareIdPrefix('crew')}${accountId}`,
  accountId,
  name,
  email: `${accountId}@example.com`,
  addedAt: 1,
  acceptedAt: 1
})
const shares = [share(BEN, 'Ben Cole'), share(LEA, 'Lea Novak'), share(ROSA, 'Rosa Klein', true)]
const BOT = { ...makeTestBot({ id: 'scout', name: 'Scout', folder: 'wish-test-bot' }), shares }

const SOUL = 'Be kind.\nNever deploy on Fridays.\nKeep it short.\n'
const FRIDAY = { old: 'Never deploy on Fridays.', next: 'Never deploy on weekends.' }

let root: string
let shareRoles: BotShareRoles
let store: BotWishStore
let wishes: BotWishes
let file: () => string
let sent: { to: string; subject: string }[]
let roles: Record<string, 'admin' | 'member'>
/** Runs while a call reads the soul or memory. */
let onRead: () => Promise<void> = async () => {}
let unreadable = false
let bots = [BOT]
let memory: ReturnType<typeof createBotMemoryRecord>

const soul = () => join(botHomeFolder(BOT), 'SOUL.md')
const memoryFile = () => join(botHomeFolder(BOT), 'MEMORY.md')
const text = (path = soul()) => readFileSync(path, 'utf8')

const runtime = (): RpcContext['runtime'] => {
  const parts = {
    bots: {
      botWishes: wishes,
      botSessions: UNSET_BOT_SESSION_HOOKS,
      getConnectorCloud: () => null,
      records: { assertEnabled: () => {}, list: () => [BOT], shareRoles }
    },
    chatHost: { ensureStructuredAgentSessionHost: async () => {} },
    mail: { notifyMessageArrived: () => {} },
    orchestration: {
      getOrchestrationDb: () => ({
        dispatchBriefs: { workerChatStamp: () => null },
        inbox: { getMessageById: () => null },
        messages: { insertMessage: (mail: (typeof sent)[number]) => sent.push(mail) }
      })
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the calls and the mail read only these fields.
  return { parts } as unknown as RpcContext['runtime']
}

let audits: BotWishAudit[] = []

/** Orca as it starts: nothing in memory, only its files. */
function start(): void {
  audits = []
  store = new BotWishStore(() => file())
  wishes = opened()
}

function opened(more: Partial<ConstructorParameters<typeof BotWishes>[0]> = {}): BotWishes {
  return new BotWishes({
    store,
    bots: () => bots,
    fs: {
      ...localBotHomeFilesystem,
      readText: async (path) => {
        await onRead()
        return unreadable ? null : localBotHomeFilesystem.readText(path)
      }
    },
    memory,
    soul: new BotSoulRecord(localBotHomeFilesystem),
    changed: () => {},
    audit: () => undefined,
    decided: (_wish, audit) => void audits.push(audit),
    onTeam: (botId) => shareRoles.hasMembers(botId),
    ownerName: () => 'Maya Lind',
    reaches: async () => reach.kind === 'reachable',
    tell: (wish, bot) => tellBotWish(runtime(), wish, bot),
    ...more
  })
}

const saveTeam = (readAt = NOW, names: Record<string, string> = {}) =>
  shareRoles.saveTeams(
    new Map([
      [
        BOT.id,
        {
          key: 'crew',
          orgId: 'org',
          teamName: 'Crew',
          ownerId: 'maya',
          readAt,
          people: Object.entries(roles).map(([accountId, role]) => ({
            accountId,
            role,
            name: names[accountId]
          }))
        }
      ]
    ])
  )

beforeEach(async () => {
  // Never the bots of this computer: the test setup gives each file a data folder of its own.
  if (!botHomeFolder(BOT).includes('orca-vitest-userdata-')) {
    throw new Error(botHomeFolder(BOT))
  }
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
  mkdirSync(botHomeFolder(BOT), { recursive: true })
  root = mkdtempSync(join(tmpdir(), 'orca-wish-'))
  file = () => join(root, 'bot-wishes.json')
  writeFileSync(soul(), SOUL)
  BOT.shares = shares
  owner.name = null
  sent = []
  reach.kind = 'reachable'
  unreadable = false
  bots = [BOT]
  onRead = async () => {}
  roles = { [BEN]: 'admin', [LEA]: 'member', [ROSA]: 'member' }
  shareRoles = new BotShareRoles({
    file: () => join(root, 'teams.json'),
    bots: () => [BOT],
    changed: () => {}
  })
  await saveTeam()
  memory = createBotMemoryRecord(
    localBotHomeFilesystem,
    createBotMemoryHistory(botMemoryHistoryFiles(() => join(root, 'history')))
  )
  start()
})

afterEach(() => {
  vi.useRealTimers()
  rmSync(root, { recursive: true, force: true })
  rmSync(botHomeFolder(BOT), { recursive: true, force: true })
})

async function ask(wish: Partial<StoredWish> = {}): Promise<string> {
  // The step before ends first: the store takes one change at a time.
  await wishes.tellOwed()
  await store.load()
  const id = wish.id ?? 'w1'
  await store.put({
    id,
    botId: BOT.id,
    chatId: 'lea-chat',
    file: 'soul',
    edits: [FRIDAY],
    title: 'No weekend deploys',
    why: 'Lea wants quiet weekends.',
    date: '2026-12-30',
    createdAt: NOW,
    askedBy: 'Lea Novak',
    people: [
      {
        kind: 'person',
        source: 'orca',
        userId: LEA,
        workspaceId: null,
        role: 'member',
        asked: true
      }
    ],
    ...wish
  })
  return id
}

/** One call as the owner (null), or as somebody the bot is shared with. */
async function call(
  who: string | null,
  name: string,
  { chat, ...params }: Record<string, unknown> = {}
) {
  const method = BOT_WISH_METHODS.find((entry) => entry.name === `bots.wishes.${name}`)!
  const context = {
    ...(who ? { callerScope: { kind: 'bot-share', botId: BOT.id, accountId: who } } : {}),
    ...(chat ? { orchestrationCaller: { sessionId: chat } } : {}),
    runtime: runtime()
  }
  return method.handler(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: each case passes its method's own params.
    method.params.parse({ botId: BOT.id, ...params }) as never,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handlers read only these fields.
    context as unknown as RpcContext
  )
}
const show = async (id: string, who: string | null = null) =>
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: what the call answers.
  (await call(who, 'show', { id })) as BotWishPage
const press = async (id: string, yes = true, who: string | null = null) =>
  call(who, 'decide', { id, yes, mark: (await show(id, who)).mark })

/** Lea through her linked login, in a chat somebody else only reads. */
const LEA_IN_SLACK: StoredWish['people'] = [
  {
    kind: 'person',
    source: 'slack',
    userId: 'U1',
    viaAccount: LEA,
    workspaceId: 'T1',
    role: 'member',
    asked: true
  },
  { kind: 'person', source: 'slack', userId: 'U2', workspaceId: 'T1', role: 'member' }
]

describe('a wish for the soul or memory', () => {
  it.each([
    ['a Member', LEA, () => {}],
    ['somebody with the bot by hand', ROSA, () => {}],
    [
      'an admin of a team not read for too long',
      BEN,
      () => saveTeam(NOW - TEAM_UNREAD_PAUSE_MS - 1)
    ],
    ['an admin who no longer has the bot', BEN, () => void (BOT.shares = shares.slice(1))]
  ])('is read and answered by nobody like %s', async (_who, person, before) => {
    await before()
    const id = await ask()
    const { mark } = await show(id)
    for (const [name, params] of [
      ['list', {}],
      ['soulHistory', {}],
      ['show', { id }],
      ['decide', { id, mark, yes: true }],
      ['decide', { id, mark, yes: false }]
    ] as const) {
      await expect(call(person, name, params)).rejects.toMatchObject({ code: 'not_found' })
    }
    expect(text()).toBe(SOUL)
    expect(await call(null, 'list')).toMatchObject([{ id, status: 'open' }])
  })

  it('saves exactly what was shown, and leaves every other byte', async () => {
    const before = '# Scout\r\n\r\nNever deploy on Fridays.\r\n\n\nKeep it short.  '
    writeFileSync(soul(), before)
    const change = await ask({ edits: [FRIDAY] })
    await press(change, true, BEN)
    const changed = before.replace(FRIDAY.old, FRIDAY.next)
    expect(text()).toBe(changed)
    const add = await ask({
      id: 'w2',
      edits: [{ old: '', next: '\n## Deploys\n\nSay who merged.' }]
    })
    const shown = await show(add)
    vi.setSystemTime(NOW + 1)
    await press(add)
    expect(text()).toBe(`${changed}\r\n\r\n## Deploys\r\n\r\nSay who merged.\r\n`)
    expect(shown.text).toEqual({ before: changed, after: text() })
    await press(await ask({ id: 'w3' }), false)
    expect(await call(BEN, 'soulHistory')).toMatchObject({
      rows: [
        { id: 'w2', by: { approved: { by: 'Maya Lind', askedBy: 'Lea Novak' } } },
        {
          id: 'w1',
          by: { approved: { by: 'Ben Cole', askedBy: 'Lea Novak' } },
          change: { added: [{ line: FRIDAY.next }], removed: [{ line: FRIDAY.old }] }
        }
      ]
    })
    vi.setSystemTime(NOW + 91 * 86_400_000)
    expect(await call(null, 'soulHistory')).toEqual({ rows: [] })
  })

  it('names the lines of a request whose change is too long to compare', async () => {
    const old = Array.from({ length: 200 }, (_, at) => `Rule ${at}.`)
    const next = old.toReversed()
    const whole = (all: string[]) => ['Kept.', ...all, 'Kept.'].join('\n')
    writeFileSync(soul(), whole(old))
    await press(await ask({ edits: [{ old: whole(old), next: whole(next) }] }))
    const lines = (all: string[]) => all.map((line) => ({ line }))
    expect(await call(null, 'soulHistory')).toMatchObject({
      rows: [{ change: { removed: lines(old), added: lines(next) } }]
    })
  })

  it('saves nothing once the text or the wish is not what the person saw', async () => {
    const id = await ask()
    const { mark } = await show(id)
    writeFileSync(soul(), `${SOUL}Say who merged.\n`)
    await expect(call(null, 'decide', { id, mark, yes: true })).rejects.toMatchObject({
      code: 'item_changed'
    })
    writeFileSync(soul(), SOUL)
    await ask({ edits: [{ old: FRIDAY.old, next: '' }] })
    await expect(call(null, 'decide', { id, mark, yes: true })).rejects.toMatchObject({
      code: 'item_changed'
    })
    expect(text()).toBe(SOUL)
  })

  it('counts the first of two presses', async () => {
    const id = await ask()
    const { mark } = await show(id)
    const [first, second] = await Promise.allSettled([
      call(BEN, 'decide', { id, mark, yes: false }),
      call(null, 'decide', { id, mark, yes: true })
    ])
    expect(first.status).toBe('fulfilled')
    expect(second).toMatchObject({ reason: { message: 'Ben Cole already said no.' } })
    expect(text()).toBe(SOUL)
  })

  it('refuses a press of somebody who lost the role while it waited', async () => {
    const id = await ask()
    const { mark } = await show(id)
    onRead = async () => {
      roles[BEN] = 'member'
      await saveTeam()
    }
    await expect(call(BEN, 'decide', { id, mark, yes: true })).rejects.toMatchObject({
      code: 'not_found'
    })
    expect(text()).toBe(SOUL)
  })

  it.each([
    ['saved', 'A\nB\n', 'approved'],
    ['not saved', 'A\nA\nB\nB\n', 'open'],
    ['changed by hand since', 'A\nA\nB\n', 'open']
  ])('after a stop, takes the file’s word: %s', async (_name, file, status) => {
    writeFileSync(soul(), file)
    const audit = { team: 'crew', by: { actor: 'usr_admin' } }
    const id = await ask({
      edits: [{ old: 'A\nB', next: '' }],
      saving: { by: null, at: NOW, text: { before: 'A\nA\nB\nB\n', after: 'A\nB\n' }, audit }
    })
    start()
    unreadable = true
    await wishes.tellOwed()
    expect(sent).toEqual([])
    expect(await call(null, 'list')).toMatchObject([{ id, status: 'saving' }])
    await expect(call(null, 'decide', { id, mark: 'any', yes: true })).rejects.toMatchObject({
      code: 'item_changed'
    })
    unreadable = false
    expect(await show(id)).toMatchObject({ status })
    expect(text()).toBe(file)
    // The team it was on then hears who approved it, not who looks now.
    expect(audits).toEqual(status === 'approved' ? [audit] : [])
    // Reading alone tells the chat: no press and no start follows.
    await vi.waitFor(() => expect(sent).toHaveLength(status === 'approved' ? 1 : 0))
  })

  it('approves nothing over a line that is not there any more', async () => {
    writeFileSync(soul(), SOUL.replace(FRIDAY.old, 'Never deploy at night.'))
    const id = await ask()
    expect(await show(id)).toMatchObject({ fit: 'changed', edits: [FRIDAY] })
    await expect(press(id)).rejects.toMatchObject({ code: 'item_changed' })
  })

  it('puts an approved conflict in the place of the newer line alone, never of one nobody approved', async () => {
    const newer = { old: FRIDAY.old, next: 'Never deploy at night.' }
    const first = await ask({ id: 'w2', edits: [newer], askedBy: 'Rosa Klein' })
    const id = await ask()
    const { mark } = await show(id)
    vi.setSystemTime(NOW + 1)
    await press(first)
    // Seen before the newer line was there.
    await expect(call(null, 'decide', { id, yes: true, mark })).rejects.toMatchObject({
      code: 'item_changed'
    })
    const { fit, today } = await show(id)
    expect({ fit, today }).toEqual({
      fit: 'changed',
      today: { line: newer.next, askedBy: 'Rosa Klein' }
    })
    const now = text()
    writeFileSync(soul(), now.replace(newer.next, 'Deploy when you like.'))
    expect(await show(id)).not.toHaveProperty('today')
    await expect(press(id)).rejects.toMatchObject({ code: 'item_changed' })
    // The named line is back twice, or the newer one stands twice: no telling which is meant.
    for (const line of [`${FRIDAY.old}\n${FRIDAY.old}`, newer.next]) {
      writeFileSync(soul(), `${now}${line}\n`)
      expect(await show(id)).not.toHaveProperty('today')
      await expect(press(id)).rejects.toMatchObject({ code: 'item_changed' })
    }
    writeFileSync(soul(), now)
    const later = await ask({ id: 'w3', createdAt: Date.now() + 1 })
    expect(await show(later)).not.toHaveProperty('today')
    await press(id)
    expect(text()).toBe(SOUL.replace(FRIDAY.old, FRIDAY.next))
  })

  it('names no newer memory line while a yes would take out a second one', async () => {
    writeFileSync(memoryFile(), '- Keep red\n')
    const [first, id] = [
      await ask({ id: 'w2', file: 'memory', edits: [{ old: 'Keep red', next: 'Keep blue' }] }),
      await ask({ file: 'memory', edits: [{ old: 'Keep red', next: 'Keep green' }] })
    ]
    vi.setSystemTime(NOW + 1)
    await press(first)
    expect(await show(id)).toHaveProperty('today')
    writeFileSync(memoryFile(), `${text(memoryFile())}- Keep   blue\n`)
    expect(await show(id)).not.toHaveProperty('today')
    await expect(press(id)).rejects.toMatchObject({ code: 'item_changed' })
  })

  it.each([
    ['a longer change', 'A\nX', [{ old: 'A\nX', next: 'B\nX' }]],
    [
      'one of several',
      'A\nX',
      [
        { old: 'A', next: 'B' },
        { old: 'X', next: 'Y' }
      ]
    ],
    ['a line made two', 'A\nX', [{ old: 'A', next: 'B\nB2' }]]
  ])('offers no yes over %s approved since', async (_name, was, edits) => {
    writeFileSync(soul(), `${was}\n`)
    const first = await ask({ id: 'w2', edits })
    const id = await ask({ edits: [{ old: 'A', next: 'C' }] })
    vi.setSystemTime(NOW + 1)
    await press(first)
    const now = text()
    expect(await show(id)).not.toHaveProperty('today')
    await expect(press(id)).rejects.toMatchObject({ code: 'item_changed' })
    expect(text()).toBe(now)
  })

  it.each([
    ['soul', soul, (line: string) => line],
    ['memory', memoryFile, (line: string) => `- 2026-12-01 ${line}`]
  ] as const)('changes nothing in the %s but the line a conflict shows', async (file, path, as) => {
    const old = 'Keep red'
    let offered = 0
    for (const lines of [[old], ['One', old], [old, '', 'Two'], ['One', '', old, 'Two', 'Two']]) {
      for (const next of ['Keep green', '', 'One', 'Two']) {
        await wishes.forget(BOT.id)
        vi.setSystemTime(NOW)
        writeFileSync(path(), lines.map((line) => `${line && as(line)}\r\n`).join(''))
        const first = await ask({ id: 'w2', file, edits: [{ old, next: 'Keep blue' }] })
        const id = await ask({ file, edits: [{ old, next }] })
        vi.setSystemTime(NOW + 1)
        await press(first)
        const before = text(path()).split('\n')
        const at = before.findIndex((line) => line.includes('Keep blue'))
        const { today } = await show(id)
        offered += today ? 1 : 0
        await press(id).catch(() => {})
        const after = text(path()).split('\n')
        const kept = before.toSpliced(at, 1)
        expect(today ? after.toSpliced(at, next ? 1 : 0) : after).toEqual(today ? kept : before)
        expect(!today || !next || after[at]!.includes(next)).toBe(true)
      }
    }
    expect(offered).toBeGreaterThan(6)
  })

  it('has no requests of a deleted bot, and follows the profile', async () => {
    const id = await ask()
    bots = []
    await expect(show(id)).rejects.toMatchObject({ code: 'not_found' })
    expect(await call(null, 'list')).toEqual([])
    bots = [BOT]
    file = () => join(root, 'other-profile.json')
    expect(await call(null, 'list')).toEqual([])
    file = () => join(root, 'bot-wishes.json')
    expect(await call(null, 'list')).toMatchObject([{ id }])
  })

  it('never writes a line that is there a second time', async () => {
    const id = await ask({ edits: [{ old: '', next: 'Be kind.' }] })
    expect(await show(id)).toMatchObject({ fit: 'there' })
    await press(id)
    expect(text()).toBe(SOUL)
    expect(
      await show(await ask({ id: 'w2', edits: [{ old: '', next: 'Be kind.\nBe brief.' }] }))
    ).toMatchObject({ fit: 'changed' })
    const signs = await show(await ask({ id: 'w3', edits: [{ old: '', next: '---\r\n***' }] }))
    expect(signs.text?.after).toBe(`${SOUL}---\n***\n`)
    writeFileSync(soul(), `${SOUL}---\n***\n`)
    expect(await show('w3')).toMatchObject({ fit: 'there' })
  })

  it.each([
    ['spacing', '- 2026-01-01 Ben  pays.', 'there', undefined],
    ['date', '- 2026-02-02 Ben pays.', 'there', undefined],
    ['line into several', 'Tom pays.\nBen pays.', 'changed', undefined]
  ])('never loses a memory line to a change of its %s', async (_what, next, fit, after) => {
    writeFileSync(memoryFile(), '# Memory\n\n- 2026-01-01 Ben pays.\n- Old note.\n')
    const id = await ask({ file: 'memory', edits: [{ old: '- 2026-01-01 Ben pays.', next }] })
    const shown = await show(id)
    expect({ fit: shown.fit, after: shown.text?.after }).toEqual({ fit, after })
  })

  it('changes the memory as its record does, with who asked and who approved in its history', async () => {
    const before = '# Memory\n\n- 2026-01-02 Ben pays.\n- 2026-01-01 Ben pays.\n- Old note.\n'
    writeFileSync(memoryFile(), before)
    memory.started(BOT.id, before)
    const id = await ask({ file: 'memory', edits: [{ old: '- 2026-01-01 Ben pays.', next: '' }] })
    await press(id, true, BEN)
    expect(text(memoryFile())).toBe('# Memory\n\n- Old note.\n')
    await press(await ask({ id: 'w2', file: 'memory', edits: [{ old: '', next: 'Lea pays.' }] }))
    expect(text(memoryFile())).toBe('# Memory\n- 2026-12-30 Lea pays.\n\n- Old note.\n')
    expect((await memory.history(BOT.id)).map(({ by }) => by)).toEqual([
      { kind: 'owner', approved: { by: 'Maya Lind', askedBy: 'Lea Novak' } },
      { kind: 'owner', approved: { by: 'Ben Cole', askedBy: 'Lea Novak' } }
    ])
  })

  it('tells only the chat where it was asked, once, and nobody when that is closed or they are gone', async () => {
    reach.kind = 'unavailable'
    await press(await ask(), false)
    await wishes.tellOwed()
    expect(sent).toEqual([])
    reach.kind = 'reachable'
    await wishes.tellOwed()
    await wishes.tellOwed()
    expect(sent).toMatchObject([
      { to: 'orca_session_id:lea-chat', subject: expect.stringContaining('declined') }
    ])
    BOT.shares = shares.filter(({ accountId }) => accountId !== LEA)
    await press(await ask({ id: 'w2' }), false)
    await press(await ask({ id: 'w4', people: LEA_IN_SLACK }), false)
    await wishes.tellOwed()
    BOT.shares = shares
    reach.kind = 'closed'
    await press(await ask({ id: 'w3' }), false)
    await wishes.tellOwed()
    reach.kind = 'reachable'
    await wishes.tellOwed()
    expect(sent).toHaveLength(1)
  })

  it.each([true, false])('tells a chat of somebody gone only without a team: %s', async (left) => {
    const people = [{ ...LEA_IN_SLACK[0]!, source: 'github' as const }]
    reach.kind = 'unavailable'
    await press(await ask({ people }), false)
    await wishes.tellOwed()
    BOT.shares = shares.filter(({ accountId }) => accountId !== LEA)
    if (left) {
      await shareRoles.saveTeams(new Map([[BOT.id, null]]))
    }
    reach.kind = 'reachable'
    await wishes.tellOwed()
    expect(sent).toHaveLength(left ? 1 : 0)
  })

  describe('asked for by the bot itself', () => {
    const person = (userId: string, more = {}) => ({
      kind: 'person',
      source: 'orca',
      userId,
      name: userId,
      workspaceId: null,
      role: 'member',
      asked: true,
      ...more
    })
    const change = (wrote: unknown[], more = {}) => {
      writers.wrote = wrote
      const [title, why] = ['No weekend deploys', 'Lea wants quiet weekends.']
      const params = { chat: 'lea-chat', file: 'soul', old: FRIDAY.old, title, why }
      return call(null, 'ask', { ...params, next: FRIDAY.next, ...more })
    }

    it('makes one request of a chat’s same change, and one for each chat that waits for its answer', async () => {
      const first = await change([person(LEA)])
      expect(await change([person(LEA)])).toEqual({ ...Object(first), again: true })
      expect(await change([person(LEA)], { chat: 'lea-other-chat' })).toMatchObject({
        again: false
      })
      expect(await change([person('tom')])).toMatchObject({ again: false })
      expect(await call(null, 'list')).toHaveLength(3)
    })

    it('shows the mail of somebody without a name to who decides, never to the bot or its memory', async () => {
      const mail = 'lea@example.com'
      const unnamed = { ...share(LEA, ''), email: mail }
      BOT.shares = [share(BEN, 'Ben Cole'), unnamed]
      writeFileSync(memoryFile(), '- Keep red\n')
      const words = { file: 'memory', old: '', next: 'Ben pays.' }
      const { id } = Object(await change([person(LEA, { name: mail })], words))
      expect(await show(id)).toMatchObject({ askedBy: mail })
      expect(await call(null, 'list')).toMatchObject([{ askedBy: mail }])
      await press(id)
      await vi.waitFor(() => expect(sent).toHaveLength(1))
      const soul = Object(await change([person(LEA, { name: mail })]))
      await press(soul.id)
      await vi.waitFor(() => expect(sent).toHaveLength(2))
      const approved = { approved: { askedBy: mail } }
      expect(await call(null, 'soulHistory')).toMatchObject({ rows: [{ by: approved }] })
      const kept = [sent, await memory.history(BOT.id), store.all(), text(memoryFile())]
      expect(JSON.stringify(kept)).not.toContain(mail)
      const { acceptedAt: _joined, ...asked } = unnamed
      Object.assign(BOT, { shares: [share(BEN, 'Ben Cole'), asked] })
      expect(JSON.stringify(await call(null, 'soulHistory'))).not.toContain(mail)
    })

    it('tells the bot no mail address of who may decide, or did', async () => {
      owner.name = 'maya@example.com'
      BOT.shares = [share(BEN, 'ben@example.com'), share(LEA, 'Lea Novak')]
      await saveTeam(NOW + 1, { [BEN]: 'ben@example.com' })
      const asked = Object(await change([person(LEA)]))
      expect(asked.approvers).toEqual(['your owner', 'an Admin'])
      const { id } = asked
      const { mark } = await show(id)
      await call(BEN, 'say', { id, mark, words: 'Only in summer.' })
      await vi.waitFor(() => expect(sent).toHaveLength(1))
      await press(id, false, BEN)
      await vi.waitFor(() => expect(sent).toHaveLength(2))
      const late = await Promise.resolve(change([person(LEA)], { requestId: id })).catch(String)
      expect(late).toContain('An Admin already said no')
      expect(sent[1]).toMatchObject({ subject: expect.stringContaining('An Admin declined') })
      expect(JSON.stringify([asked, sent])).not.toContain('@')
    })

    it('needs a new yes for a new version, whatever was pressed or said before', async () => {
      const id = await ask()
      const { mark } = await show(id)
      await expect(call(LEA, 'say', { id, mark, words: null })).rejects.toMatchObject({
        code: 'not_found'
      })
      await call(BEN, 'say', { id, mark, words: 'Only in summer.' })
      expect(await show(id)).toMatchObject({ status: 'told', told: { by: 'Ben Cole' } })
      await vi.waitFor(() => expect(sent).toHaveLength(1))
      // The thread it was asked in hears nothing before it is decided.
      expect(sent[0]).toMatchObject({ payload: expect.not.stringContaining('askedInConversation') })
      const told = await show(id)
      const answered = `${id}.${told.told!.at}`
      await call(BEN, 'say', { id, mark: told.mark, words: 'Or only in August.' })
      // Written before the bot heard the newer answer.
      await expect(change([person(LEA)], { requestId: answered })).rejects.toMatchObject({
        code: 'item_changed'
      })
      const newer = `${id}.${(await show(id)).told!.at}`
      await change([person(LEA)], { requestId: newer, title: 'Same words, new title' })
      const renamed = await show(id)
      // The older answer's version comes last, when the newer one's already waits.
      await expect(change([person(LEA)], { requestId: answered })).rejects.toMatchObject({
        code: 'item_changed'
      })
      expect(await show(id)).toEqual(renamed)
      await change([person(LEA)], { requestId: id, next: 'Never deploy in summer.' })
      for (const seen of [mark, told.mark, renamed.mark]) {
        await expect(call(null, 'decide', { id, mark: seen, yes: true })).rejects.toMatchObject({
          code: 'item_changed'
        })
      }
      expect(text()).toBe(SOUL)
      await press(id)
      expect(text()).toContain('Never deploy in summer.')
      await expect(change([person(LEA)], { requestId: id })).rejects.toMatchObject({
        code: 'item_closed'
      })
    })

    it.each(['closed', 'unavailable'])('keeps no words for a chat that is %s', async (kind) => {
      const id = await ask()
      const { mark } = await show(id)
      reach.kind = kind
      await expect(call(BEN, 'say', { id, mark, words: null })).rejects.toThrow('was not sent')
      expect(await show(id)).toMatchObject({ status: 'open', mark })
    })

    it('tells nobody who may not decide anything of a request they answer', async () => {
      const id = await ask()
      const { mark } = await show(id)
      reach.kind = 'closed'
      const say = () => call(LEA, 'say', { id, mark, words: null })
      await expect(say()).rejects.toMatchObject({ code: 'not_found' })
      await press(id, false)
      await expect(say()).rejects.toMatchObject({ code: 'not_found' })
    })

    it('puts a request back in sight when its chat closed before it heard the words', async () => {
      const id = await ask()
      const { mark } = await show(id)
      reach.kind = 'unavailable'
      onRead = async () => {}
      wishes = opened({ reaches: async () => true })
      await call(BEN, 'say', { id, mark, words: null })
      expect(await show(id)).toMatchObject({ status: 'told' })
      reach.kind = 'closed'
      await wishes.tellOwed()
      expect(await show(id)).toMatchObject({ status: 'open' })
      expect(sent).toEqual([])
    })

    it('takes a new version from the chat it was asked in alone', async () => {
      const id = await ask()
      await expect(
        change([person(LEA)], { requestId: id, chat: 'tom-chat' })
      ).rejects.toMatchObject({ code: 'not_found' })
    })
  })
})
