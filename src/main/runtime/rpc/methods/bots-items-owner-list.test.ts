import { afterEach, expect, it } from 'vitest'
import type { Bot } from '../../../../shared/bot-types'
import type { BotItem } from '../../../../shared/bots/items/bot-items'
import { botItemActorName } from '../../../../shared/bots/items/bot-item-actor-name'
import type { BotItemBotActor } from '../../../bots/bot-items-input'
import { botItemChangeMail } from '../../../bots/bot-items-mail-text'
import type { BotItemRecord } from '../../../bots/bot-items-schema'
import { BotItemsStore } from '../../../bots/bot-items-store'
import { botItemListScope, botItemsOfPeople } from '../../../bots/bot-item-access'
import { makeTestBot } from '../../../bots/bot.test-fixture'
import type { RpcContext } from '../core'
import { BOT_METHODS } from './bots'
import { BOT_ITEMS_OWNER_METHODS } from './bots-items-owner-methods'
import { itemsSeenOf, itemsViewerOf, markItemsSeen, ownerActor } from './bots-items-owner-person'

const AGENT: BotItemBotActor = { kind: 'bot', botId: 'bot-1', chatId: 'chat-1' }
const share = (accountId: string, name: string, email: string) =>
  ({ kind: 'account', shareId: `s-${accountId}`, accountId, name, email, addedAt: 1 }) as const
const BOT: Bot = makeTestBot({
  id: 'bot-1',
  shares: [
    share('acct-a', 'Alice Park', 'a@example.com'),
    share('acct-d', 'Dana Reyes', 'd@example.com')
  ]
})

const stores: BotItemsStore[] = []
afterEach(() => stores.splice(0).forEach((store) => store.dispose()))

function seeded(): BotItemsStore {
  const store = BotItemsStore.open(':memory:')
  stores.push(store)
  const add = (title: string, actsForAccount: string | null): string =>
    store.add(
      {
        ownerBotId: 'bot-1',
        chatId: 'chat-1',
        source: { kind: 'home', title: null },
        actsForAccounts: actsForAccount === null ? null : [actsForAccount],
        title,
        status: 'working',
        links: []
      },
      AGENT
    ).uid
  add('Mine', null)
  add('Alice open', 'acct-a')
  store.set(add('Alice closed', 'acct-a'), { status: 'done', note: 'Shipped' }, AGENT)
  return store
}

async function list(
  store: BotItemsStore,
  person?: string | null
): Promise<{ items: BotItem[]; counts: Record<string, number> }> {
  const method = BOT_ITEMS_OWNER_METHODS.find((entry) => entry.name === 'bots.items.owner.list')!
  const context = {
    runtime: {
      bots: { assertEnabled: () => {}, list: () => [BOT] },
      botItems: {
        store: () => store,
        views: async (records: readonly BotItemRecord[]) =>
          records.map((record) => ({ uid: record.uid, title: record.title, status: record.status }))
      }
    }
  }
  const params = method.params.parse({
    botId: 'bot-1',
    ...(person !== undefined ? { person } : {})
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only these context parts
  const rpcContext = context as unknown as RpcContext
  return await method.handler(params, rpcContext)
}

const rows = (read: { items: BotItem[] }): string[] =>
  read.items.map((item) =>
    item.people ? `${item.title} · ${item.people.map((p) => p.name).join(', ')}` : item.title
  )

it("lists the owner's own items alone, counts included", async () => {
  const read = await list(seeded(), null)
  expect(rows(read)).toEqual(['Mine'])
  expect(read.counts).toEqual({ working: 1 })
})

it("lists everyone's, each teammate's item naming them and the owner's unmarked", async () => {
  const read = await list(seeded())
  expect(rows(read).toSorted()).toEqual([
    'Alice closed · Alice Park',
    'Alice open · Alice Park',
    'Mine'
  ])
  expect(read.counts).toEqual({ working: 2, done: 1 })
})

it("lists a picked teammate's items alone, and none for one with no items", async () => {
  const store = seeded()
  const alice = await list(store, 'acct-a')
  expect(rows(alice).toSorted()).toEqual(['Alice closed · Alice Park', 'Alice open · Alice Park'])
  expect(alice.counts).toEqual({ working: 1, done: 1 })
  expect(await list(store, 'acct-d')).toMatchObject({ items: [], counts: {} })
})

it('counts old Needs you for each person and keeps snooze deadlines within their scope', async () => {
  const store = seeded()
  const now = 1_800_000_000_000
  const day = 86_400_000
  const ask = (title: string, accounts: string[] | null) => {
    const { uid } = store.add(
      {
        ownerBotId: 'bot-1',
        chatId: 'chat-1',
        source: { kind: 'home', title: null },
        actsForAccounts: accounts,
        title,
        status: 'working',
        links: []
      },
      AGENT,
      now - 7 * day
    )
    const { eventId } = store.set(
      uid,
      { status: 'needs_you', comment: 'Which one?' },
      AGENT,
      now - 6 * day
    )
    return { uid, othersLastEventId: eventId! }
  }
  const mine = ask('Mine to answer', null)
  const alice = ask('Alice to answer', ['acct-a'])
  const snoozed = ask('Alice to answer later', ['acct-a'])
  store.ownerSnooze({ items: [snoozed], until: now + day }, { kind: 'owner' }, now - day)
  const owner = botItemListScope(botItemsOfPeople(null))
  const teammate = botItemListScope(botItemsOfPeople(['acct-a']))
  const ids = [BOT.id]
  const badge = store.needsYou(ids, now, undefined, owner)
  expect(badge).toEqual({
    counts: { [BOT.id]: 1 },
    othersLast: { [BOT.id]: mine.othersLastEventId },
    at: now
  })
  expect((await list(store, null)).counts.needs_you).toBe(badge.counts[BOT.id])
  expect(store.needsYou(ids, now, undefined, teammate)).toEqual({
    counts: { [BOT.id]: 1 },
    othersLast: { [BOT.id]: alice.othersLastEventId },
    staleInMs: day,
    at: now
  })
  expect(store.needsYou(ids, now, undefined, {}).counts).toEqual({ [BOT.id]: 2 })
  expect(store.needsYou(ids, now, { [BOT.id]: 5 }, teammate)).toEqual({
    counts: {},
    othersLast: {},
    staleInMs: day,
    at: now
  })
})

it("writes the owner's own panel actions as the owner, naming no teammate", () => {
  const runtime = { bots: { assertEnabled: () => {} } }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ownerActor reads only the caller, scope, device and assertEnabled
  const owner = { runtime } as unknown as RpcContext
  expect(ownerActor(owner)).toEqual({ kind: 'owner' })
  expect(ownerActor({ ...owner, pairedDeviceId: 'phone' })).toEqual({
    kind: 'owner',
    device: 'phone'
  })
})

it('attributes paired-host teammate writes in ownerActor, Activity, and mail while keeping the host owner as You / Your owner', () => {
  const claims = new Map<string, { id: string; name?: string }>([
    ['dev-dana', { id: 'acct-dana', name: 'Dana Park' }],
    ['dev-sam', { id: 'acct-sam', name: 'Sam Rivera' }]
  ])
  const makeCtx = (
    deviceId: string,
    hostAccountId: string | null,
    extra: Partial<RpcContext> = {}
  ): RpcContext =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ownerActor reads only caller, callerScope, clientKind, deviceSelf, pairedDeviceId, and these runtime hooks
    ({
      caller: { kind: 'paired-device', deviceId },
      pairedDeviceId: deviceId,
      runtime: {
        bots: { assertEnabled: () => {}, list: () => [BOT] },
        pairedDeviceAccount: (id: string, conn?: { id: string; name?: string } | null) =>
          conn ?? claims.get(id) ?? null,
        getConnectorCloud: () => ({ signedInAccount: () => hostAccountId })
      },
      ...extra
    }) as unknown as RpcContext

  const danaActor = ownerActor(makeCtx('dev-dana', 'acct-sam'))
  expect(danaActor).toEqual({
    kind: 'owner',
    device: 'dev-dana',
    person: { accountId: 'acct-dana', name: 'Dana Park' }
  })
  // Owner's own paired computer stores no person.
  const samOwnPaired = ownerActor(makeCtx('dev-sam', 'acct-sam'))
  expect(samOwnPaired).toEqual({ kind: 'owner', device: 'dev-sam' })
  // Signed-out host still attributes a paired computer's account.
  expect(ownerActor(makeCtx('dev-sam', null))).toEqual({
    kind: 'owner',
    device: 'dev-sam',
    person: { accountId: 'acct-sam', name: 'Sam Rivera' }
  })
  // bot-share keeps the share's authoritative name; owner-view omits person.
  expect(
    ownerActor(
      makeCtx('dev-dana', 'acct-sam', {
        callerScope: { kind: 'bot-share', botId: 'bot-1', accountId: 'acct-d' }
      })
    )
  ).toEqual({
    kind: 'owner',
    device: 'dev-dana',
    person: { accountId: 'acct-d', name: 'Dana Reyes' }
  })
  expect(
    ownerActor(
      makeCtx('dev-dana', 'acct-sam', {
        callerScope: {
          kind: 'bot-share',
          botId: 'bot-1',
          accountId: 'acct-d',
          viewedBy: 'owner'
        }
      })
    )
  ).toEqual({ kind: 'owner', device: 'dev-dana' })

  // End-to-end store -> Activity + mail attribution for paired teammate vs owner's own paired computer.
  const store = BotItemsStore.open(':memory:')
  stores.push(store)
  const { uid } = store.add(
    {
      ownerBotId: 'bot-1',
      chatId: 'chat-1',
      source: { kind: 'home', title: null },
      title: 'Release checklist',
      status: 'working',
      links: []
    },
    AGENT
  )
  store.ownerComment(uid, 'Please hold the deploy.', danaActor)
  const [danaMail] = store.owedMail(0).mails
  const renderedDanaMail = botItemChangeMail(danaMail!.changes)
  expect(renderedDanaMail?.subject).toBe('Dana Park commented (item 1 "Release checklist")')
  expect(renderedDanaMail?.subject).not.toContain("Your owner's teammate")
  expect(renderedDanaMail?.body).toContain('Dana Park changed item 1 "Release checklist":')
  store.markMailSent(danaMail!.changes.map(({ event }) => event.id))

  store.ownerComment(uid, 'Proceed now.', samOwnPaired)
  const [samMail] = store.owedMail(0).mails
  const renderedSamMail = botItemChangeMail(samMail!.changes)
  expect(renderedSamMail?.subject).toBe('Your owner commented (item 1 "Release checklist")')

  const t = (_key: string, fallback: string) => fallback
  const item: BotItem = {
    uid,
    number: 1,
    owner: { botId: 'bot-1', name: 'Helper' },
    title: 'Release checklist',
    description: null,
    doneMeans: null,
    status: 'working',
    chat: { id: 'chat-1', kind: 'home', title: null },
    madeBy: null,
    question: null,
    closeNote: null,
    wait: null,
    links: [],
    version: 1,
    lastEventId: 'e3',
    othersLastEventId: 'e3',
    snoozedUntil: null,
    lastActivityAt: 1_000,
    createdAt: 1_000,
    updatedAt: 1_000,
    closedAt: null
  }
  const events = store.events(uid, 0, 10)
  const danaEvent = {
    id: 'e2',
    kind: 'commented' as const,
    actor: events[1]!.actor,
    data: events[1]!.data,
    at: events[1]!.createdAt
  }
  const samEvent = {
    id: 'e3',
    kind: 'commented' as const,
    actor: events[2]!.actor,
    data: events[2]!.data,
    at: events[2]!.createdAt
  }
  expect(botItemActorName(danaEvent, item, t, undefined, 'acct-sam')).toBe('Dana Park')
  expect(botItemActorName(danaEvent, item, t, undefined, 'acct-dana')).toBe('You')
  expect(botItemActorName(samEvent, item, t, undefined, 'acct-sam')).toBe('You')
})

it('excludes paired-computer own comments from unread while keeping them unread for the host owner', () => {
  const claims = new Map<string, { id: string; name?: string }>([
    ['dev-dana', { id: 'acct-dana', name: 'Dana Park' }],
    ['dev-sam', { id: 'acct-sam', name: 'Sam Rivera' }]
  ])
  const pairedCtx = (deviceId: string, hostAccountId: string | null): RpcContext =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ownerActor/itemsViewerOf read only caller, pairedDeviceId, and these runtime hooks
    ({
      caller: { kind: 'paired-device', deviceId },
      pairedDeviceId: deviceId,
      runtime: {
        bots: { assertEnabled: () => {}, list: () => [BOT] },
        pairedDeviceAccount: (id: string) => claims.get(id) ?? null,
        getConnectorCloud: () => ({ signedInAccount: () => hostAccountId })
      }
    }) as unknown as RpcContext
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: itemsViewerOf reads only caller/callerScope
  const hostOwnerCtx = { caller: { kind: 'desktop' }, runtime: {} } as unknown as RpcContext

  const store = BotItemsStore.open(':memory:')
  stores.push(store)
  const addItem = (title: string) =>
    store.add(
      {
        ownerBotId: 'bot-1',
        chatId: 'chat-1',
        source: { kind: 'home', title: null },
        title,
        status: 'working',
        links: []
      },
      AGENT
    )

  // Signed-in host: teammate Dana comments from her paired laptop.
  const sharedItem = addItem('Release checklist')
  const danaCtx = pairedCtx('dev-dana', 'acct-sam')
  const samPairedCtx = pairedCtx('dev-sam', 'acct-sam')
  const danaComment = store.ownerComment(sharedItem.uid, 'Hold deploy.', ownerActor(danaCtx))
  expect(itemsViewerOf(danaCtx)).toBe('acct-dana')
  expect(
    store.viewRows([sharedItem.uid], false, itemsViewerOf(danaCtx)).othersLast[sharedItem.uid]
  ).toBe(sharedItem.eventId)
  expect(
    store.viewRows([sharedItem.uid], false, itemsViewerOf(hostOwnerCtx)).othersLast[sharedItem.uid]
  ).toBe(danaComment.eventId)
  expect(
    store.viewRows([sharedItem.uid], false, itemsViewerOf(samPairedCtx)).othersLast[sharedItem.uid]
  ).toBe(danaComment.eventId)

  // Signed-out host: solo user Sam comments from his paired laptop.
  const soloItem = addItem('Nightly build')
  const soloSignedOutCtx = pairedCtx('dev-sam', null)
  store.ownerComment(soloItem.uid, 'Looks good.', ownerActor(soloSignedOutCtx))
  expect(itemsViewerOf(soloSignedOutCtx)).toBe('acct-sam')
  expect(
    store.viewRows([soloItem.uid], false, itemsViewerOf(soloSignedOutCtx)).othersLast[soloItem.uid]
  ).toBe(soloItem.eventId)
})

it('keeps the host owner unread intact when a paired teammate opens Items', async () => {
  let savedBot: Bot = { ...BOT, itemsSeen: 1 }
  const claims = new Map<string, { id: string; name?: string }>([
    ['dev-dana', { id: 'acct-dana', name: 'Dana Park' }],
    ['dev-sam', { id: 'acct-sam', name: 'Sam Rivera' }]
  ])
  const botsPort = {
    assertEnabled: () => {},
    list: () => [savedBot],
    update: async (_id: string, patch: (bot: Bot) => Partial<Bot>) => {
      savedBot = { ...savedBot, ...patch(savedBot) }
      return savedBot
    }
  }
  const pairedCtx = (deviceId: string): RpcContext =>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ownerActor/itemsSeenOf/markItemsSeen read only caller, pairedDeviceId, and these runtime hooks
    ({
      caller: { kind: 'paired-device', deviceId },
      pairedDeviceId: deviceId,
      runtime: {
        bots: botsPort,
        pairedDeviceAccount: (id: string) => claims.get(id) ?? null,
        getConnectorCloud: () => ({ signedInAccount: () => 'acct-sam' })
      }
    }) as unknown as RpcContext
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: itemsSeenOf/markItemsSeen read only caller/callerScope and runtime.bots
  const hostOwnerCtx = {
    caller: { kind: 'desktop' },
    runtime: { bots: botsPort }
  } as unknown as RpcContext

  const store = BotItemsStore.open(':memory:')
  stores.push(store)
  const created = store.add(
    {
      ownerBotId: 'bot-1',
      chatId: 'chat-1',
      source: { kind: 'home', title: null },
      title: 'Release checklist',
      status: 'working',
      links: []
    },
    AGENT
  )
  const danaCtx = pairedCtx('dev-dana')
  const samPairedCtx = pairedCtx('dev-sam')
  const comment = store.ownerComment(created.uid, 'Hold deploy.', ownerActor(danaCtx))

  // Paired teammate Dana opens Items: writes her own cursor without advancing host owner Sam's cursor.
  await markItemsSeen(danaCtx, BOT.id, comment.eventId!)
  expect(itemsSeenOf(danaCtx, savedBot)).toBe(comment.eventId)
  expect(itemsSeenOf(hostOwnerCtx, savedBot)).toBe(1)
  expect(itemsSeenOf(samPairedCtx, savedBot)).toBe(1)
  expect(
    store.viewRows([created.uid], false, itemsViewerOf(hostOwnerCtx)).othersLast[created.uid]
  ).toBeGreaterThan(itemsSeenOf(hostOwnerCtx, savedBot))

  // Owner's own paired computer opening Items advances the owner's cursor without changing Dana's.
  await markItemsSeen(samPairedCtx, BOT.id, comment.eventId!)
  expect(itemsSeenOf(hostOwnerCtx, savedBot)).toBe(comment.eventId)
  expect(savedBot.itemsSeenBy?.['acct-dana']).toBe(comment.eventId)
})

it("lists each paired account's own seen cursor on the bot", async () => {
  const bot = { ...BOT, itemsSeen: 6, itemsSeenBy: { 'acct-dana': 1 } }
  const listing = BOT_METHODS.find((entry) => entry.name === 'bots.list')!
  const forAccount = async (accountId: string) => {
    const context = {
      caller: { kind: 'paired-device', deviceId: 'desktop' },
      runtime: {
        bots: { listing: () => ({ bots: [bot], botsEnabled: true }) },
        pairedDeviceAccount: () => ({ id: accountId }),
        getConnectorCloud: () => ({
          signedInAccount: () => 'acct-owner',
          botListFacts: () => ({})
        }),
        getWebhooks: () => null,
        servesWithoutWindow: () => false,
        getUIState: () => ({}),
        getExistingOrchestrationDb: () => null,
        listAutomationsForScope: () => ({ automations: [] }),
        botItems: { needsYouCounts: () => null }
      }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: supplies the bots.list ports and paired caller used by the handler.
    return listing.handler(undefined, context as unknown as RpcContext)
  }

  expect((await forAccount('acct-dana')).bots[0]?.itemsSeen).toBe(1)
  expect((await forAccount('acct-owner')).bots[0]?.itemsSeen).toBe(6)
  expect((await forAccount('acct-new')).bots[0]?.itemsSeen).toBeUndefined()
})

it('keeps the paired accountId as viewer with a fallback name when a paired claim has a blank display name', () => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ownerActor/itemsViewerOf read only caller, pairedDeviceId, and these runtime hooks
  const blankNameCtx = {
    caller: { kind: 'paired-device', deviceId: 'dev-blank' },
    pairedDeviceId: 'dev-blank',
    runtime: {
      bots: { assertEnabled: () => {}, list: () => [BOT] },
      pairedDeviceAccount: () => ({ id: 'acct-quinn', name: '   ' }),
      getConnectorCloud: () => ({ signedInAccount: () => 'acct-sam' })
    }
  } as unknown as RpcContext

  expect(itemsViewerOf(blankNameCtx)).toBe('acct-quinn')
  expect(ownerActor(blankNameCtx)).toEqual({
    kind: 'owner',
    device: 'dev-blank',
    person: { accountId: 'acct-quinn', name: 'Teammate' }
  })
})

it('keeps teammate scope and chat boundaries on needsYouOnly and returns only needs_you items without links', async () => {
  const store = BotItemsStore.open(':memory:')
  stores.push(store)
  const addItem = (
    botId: string,
    chatId: string,
    title: string,
    actsForAccounts: string[] | null,
    status: 'planned' | 'working' | 'waiting' | 'needs_you' | 'done' | 'canceled'
  ) => {
    const actor: BotItemBotActor = { kind: 'bot', botId, chatId }
    const { uid } = store.add(
      {
        ownerBotId: botId,
        chatId,
        source: { kind: 'home', title: null },
        actsForAccounts,
        title,
        status: status === 'planned' ? 'planned' : 'working',
        links: [{ kind: 'dispatch', ref: `ctx_${title.replaceAll(/\W+/g, '_')}` }]
      },
      actor
    )
    if (status === 'needs_you') {
      store.set(uid, { status: 'needs_you', comment: `Question for ${title}` }, actor)
    } else if (status === 'waiting') {
      store.set(uid, { status: 'waiting', note: 'Waiting on CI' }, actor)
    } else if (status === 'done') {
      store.set(uid, { status: 'done', note: 'Closed' }, actor)
    } else if (status === 'canceled') {
      store.set(uid, { status: 'canceled', reason: 'Closed' }, actor)
    }
    return uid
  }

  addItem('bot-1', 'chat-1', 'Alice needs you chat-1', ['acct-a'], 'needs_you')
  addItem('bot-1', 'chat-2', 'Alice needs you chat-2', ['acct-a'], 'needs_you')
  addItem('bot-1', 'chat-1', 'Alice planned', ['acct-a'], 'planned')
  addItem('bot-1', 'chat-1', 'Alice working', ['acct-a'], 'working')
  addItem('bot-1', 'chat-1', 'Alice waiting', ['acct-a'], 'waiting')
  addItem('bot-1', 'chat-1', 'Alice done', ['acct-a'], 'done')
  addItem('bot-1', 'chat-1', 'Alice canceled', ['acct-a'], 'canceled')
  addItem('bot-1', 'chat-1', 'Dana needs you', ['acct-d'], 'needs_you')
  addItem('bot-1', 'chat-1', 'Owner needs you', null, 'needs_you')
  addItem('bot-2', 'chat-1', 'Other bot Alice needs you', ['acct-a'], 'needs_you')

  const method = BOT_ITEMS_OWNER_METHODS.find((entry) => entry.name === 'bots.items.owner.list')!
  const includeLinksCalls: (boolean | undefined)[] = []
  const teammateContext = {
    callerScope: { kind: 'bot-share', botId: 'bot-1', accountId: 'acct-a' },
    runtime: {
      bots: { assertEnabled: () => {}, list: () => [BOT] },
      botItems: {
        store: () => store,
        views: async (
          records: readonly BotItemRecord[],
          _summary?: boolean,
          _withWaitingAsks?: boolean,
          viewer?: string,
          includeLinks?: boolean
        ) => {
          includeLinksCalls.push(includeLinks)
          const viewRows = store.viewRows(
            records.map((r) => r.uid),
            false,
            viewer,
            includeLinks
          )
          return records.map((record) => ({
            uid: record.uid,
            title: record.title,
            status: record.status,
            links: viewRows.links[record.uid] ?? []
          }))
        }
      }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the list handler reads only these context fields.
  const rpcContext = teammateContext as unknown as RpcContext

  const allAlice = await method.handler(
    method.params.parse({ botId: 'bot-1', needsYouOnly: true, summary: true }),
    rpcContext
  )
  expect(allAlice.items.map((item) => item.title).toSorted()).toEqual([
    'Alice needs you chat-1',
    'Alice needs you chat-2'
  ])
  expect(allAlice.items.every((item) => item.status === 'needs_you')).toBe(true)
  expect(allAlice.items.every((item) => item.links.length === 0)).toBe(true)
  expect(allAlice.counts).toEqual({})
  expect(includeLinksCalls).toEqual([false])

  const chatOneOnly = await method.handler(
    method.params.parse({ botId: 'bot-1', chatId: 'chat-1', needsYouOnly: true, summary: true }),
    rpcContext
  )
  expect(chatOneOnly.items.map((item) => item.title)).toEqual(['Alice needs you chat-1'])
  expect(chatOneOnly.counts).toEqual({})
})

it('skips redundant per-page count scans in allOpenItems while preserving exact counts', async () => {
  const store = BotItemsStore.open(':memory:')
  stores.push(store)
  for (let i = 0; i < 205; i += 1) {
    store.add(
      {
        ownerBotId: 'bot-1',
        chatId: 'chat-1',
        source: { kind: 'home', title: null },
        title: `Open ${i}`,
        status: 'working',
        links: []
      },
      AGENT
    )
  }
  const listCalls: { statuses: readonly string[]; skipCounts?: boolean }[] = []
  const wrappedStore = {
    list: async (query: Parameters<BotItemsStore['list']>[0]) => {
      listCalls.push({ statuses: query.statuses, skipCounts: query.skipCounts })
      return store.list(query)
    }
  }
  const method = BOT_ITEMS_OWNER_METHODS.find((entry) => entry.name === 'bots.items.owner.list')!
  const context = {
    runtime: {
      bots: { assertEnabled: () => {}, list: () => [BOT] },
      botItems: {
        store: () => wrappedStore,
        views: async (records: readonly BotItemRecord[]) =>
          records.map((record) => ({ uid: record.uid, title: record.title, status: record.status }))
      }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the list handler reads only these context fields.
  const read = await method.handler(method.params.parse({ botId: 'bot-1' }), context as RpcContext)

  expect(read.items).toHaveLength(205)
  expect(read.counts).toEqual({ working: 205 })
  // Three open-item pages (listPageMax=100) all skip counts; only the final closed-items call computes counts.
  expect(listCalls).toHaveLength(4)
  expect(listCalls.slice(0, 3).every((call) => call.skipCounts === true)).toBe(true)
  expect(listCalls[3]?.skipCounts).toBeUndefined()
})

it('filters out items whose status changed between list and view hydration when needsYouOnly is true', async () => {
  const store = BotItemsStore.open(':memory:')
  stores.push(store)
  const addNeedsYou = (title: string): string => {
    const { uid } = store.add(
      {
        ownerBotId: 'bot-1',
        chatId: 'chat-1',
        source: { kind: 'home', title: null },
        title,
        status: 'working',
        links: []
      },
      AGENT
    )
    store.set(uid, { status: 'needs_you', comment: `Question for ${title}` }, AGENT)
    return uid
  }
  const staysNeedsYou = addNeedsYou('Still needs you')
  const changedFullList = addNeedsYou('Resumed before full hydration')
  const changedUidList = addNeedsYou('Closed before uid hydration')

  const method = BOT_ITEMS_OWNER_METHODS.find((entry) => entry.name === 'bots.items.owner.list')!
  let onBeforeViewRows: (() => void) | undefined
  const context = {
    runtime: {
      bots: { assertEnabled: () => {}, list: () => [BOT] },
      botItems: {
        store: () => store,
        views: async (records: readonly BotItemRecord[]) => {
          onBeforeViewRows?.()
          const viewRows = store.viewRows(
            records.map((record) => record.uid),
            false,
            undefined,
            false
          )
          const byUid = new Map(viewRows.items.map((item) => [item.uid, item]))
          return records.map((record) => {
            const current = byUid.get(record.uid) ?? record
            return { uid: current.uid, title: current.title, status: current.status }
          })
        }
      }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the list handler reads only these context fields.
  const rpcContext = context as unknown as RpcContext

  onBeforeViewRows = () => {
    store.set(changedFullList, { status: 'working', note: 'Picked up concurrently' }, AGENT)
  }
  const fullRead = await method.handler(
    method.params.parse({ botId: 'bot-1', needsYouOnly: true, summary: true }),
    rpcContext
  )
  expect(fullRead.items.map((item) => item.uid).toSorted()).toEqual(
    [staysNeedsYou, changedUidList].toSorted()
  )
  expect(fullRead.items.every((item) => item.status === 'needs_you')).toBe(true)

  onBeforeViewRows = () => {
    store.set(changedUidList, { status: 'done', note: 'Closed concurrently' }, AGENT)
  }
  const uidRead = await method.handler(
    method.params.parse({
      botId: 'bot-1',
      needsYouOnly: true,
      uids: [staysNeedsYou, changedUidList],
      summary: true
    }),
    rpcContext
  )
  expect(uidRead.items.map((item) => item.uid)).toEqual([staysNeedsYou])
  expect(uidRead.items.every((item) => item.status === 'needs_you')).toBe(true)
})
