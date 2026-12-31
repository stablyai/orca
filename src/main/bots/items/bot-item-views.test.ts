import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { botItemViewsFromRows, type BotItemViewDeps } from './bot-item-views'
import type { BotItemBotActor, BotItemOwnerActor } from './bot-items-input'
import { BotItemLinkJoin } from './bot-items-link-join'
import { BotItemsStore } from './bot-items-store'
import { makeTestBot } from '../core/bot.test-fixture'

const NOW = 1_800_000_000_000
const AGENT: BotItemBotActor = { kind: 'bot', botId: 'bot-1', chatId: 'chat-1' }
const OWNER: BotItemOwnerActor = { kind: 'owner' }
const stores: BotItemsStore[] = []
const tempDirs: string[] = []
afterEach(() => {
  stores.splice(0).forEach((store) => store.dispose())
  tempDirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }))
})

const deps: BotItemViewDeps = {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the other reads are unused when links are empty.
  join: { automationsById: () => undefined } as unknown as BotItemViewDeps['join'],
  bots: () => [],
  owningChat: () => ({ id: 'chat-1', kind: 'home', title: null })
}

it('names who asked an open question after the item is handed on', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-item-views-'))
  tempDirs.push(dir)
  const store = BotItemsStore.open(join(dir, 'bot-items.sqlite'))
  stores.push(store)
  const source = { kind: 'home', title: null } as const
  const { uid } = store.add(
    {
      ownerBotId: AGENT.botId,
      chatId: AGENT.chatId,
      source,
      title: 'Pick a hall',
      status: 'working',
      links: []
    },
    AGENT,
    NOW
  )
  store.set(uid, { status: 'needs_you', comment: 'Which hall?' }, AGENT, NOW + 1000)
  const next = { kind: 'bot', botId: 'next', name: 'Next', chatId: 'next-chat', source } as const
  store.reassign(uid, next, OWNER, { fromBotId: AGENT.botId }, NOW + 2000)
  const [view] = await botItemViewsFromRows(
    deps,
    [store.get(uid)!],
    store.viewRows([uid]),
    true,
    true
  )
  expect(view!.owner.botId).toBe('next')
  expect(view!.question?.asked).toEqual({ actor: AGENT, at: NOW + 1000 })
})

it('shows the one-time 3-day check-back, then what happened after it fired', async () => {
  const store = BotItemsStore.open(':memory:')
  stores.push(store)
  const { uid } = store.add(
    {
      ownerBotId: AGENT.botId,
      chatId: AGENT.chatId,
      source: { kind: 'home', title: null },
      title: 'Wait for release',
      status: 'working',
      links: []
    },
    AGENT,
    NOW
  )
  store.set(
    uid,
    {
      status: 'waiting',
      note: 'Next release is unscheduled',
      waitingOn: { type: 'external', ref: 'release' },
      waitingRole: 'architect'
    },
    AGENT,
    NOW + 1000
  )
  const [waiting] = await botItemViewsFromRows(deps, [store.get(uid)!], store.viewRows([uid]), true)
  expect(waiting!.wait).toMatchObject({
    text: 'Next release is unscheduled',
    on: { type: 'external', ref: 'release' },
    role: 'architect',
    wake: {
      watches: [],
      automations: [],
      checkBack: { dueAt: NOW + 1000 + 3 * 24 * 60 * 60 * 1000 },
      considerPlanned: true
    }
  })

  store.waitingCheckBacks(NOW + 4 * 24 * 60 * 60 * 1000, [AGENT.botId])
  const [checkedBack] = await botItemViewsFromRows(
    deps,
    [store.get(uid)!],
    store.viewRows([uid]),
    true
  )
  expect(checkedBack!.wait?.wake).toEqual({
    watches: [],
    automations: [],
    checkBack: { firedAt: NOW + 4 * 24 * 60 * 60 * 1000 },
    considerPlanned: true
  })
})

it('marks a pending check-back while its owning bot is paused, but keeps fired history unchanged', async () => {
  const store = BotItemsStore.open(':memory:')
  stores.push(store)
  const { uid } = store.add(
    {
      ownerBotId: AGENT.botId,
      chatId: AGENT.chatId,
      source: { kind: 'home', title: null },
      title: 'Wait for release',
      status: 'working',
      links: []
    },
    AGENT,
    NOW
  )
  store.set(uid, { status: 'waiting', note: 'Next release is unscheduled' }, AGENT, NOW + 1000)
  const pausedDeps: BotItemViewDeps = {
    ...deps,
    bots: () => [makeTestBot({ id: AGENT.botId, paused: true })]
  }
  const [waiting] = await botItemViewsFromRows(
    pausedDeps,
    [store.get(uid)!],
    store.viewRows([uid]),
    true
  )
  expect(waiting!.wait?.wake?.checkBack).toEqual({
    dueAt: NOW + 1000 + 3 * 24 * 60 * 60 * 1000,
    botPaused: true
  })

  store.waitingCheckBacks(NOW + 4 * 24 * 60 * 60 * 1000, [AGENT.botId])
  const [checkedBack] = await botItemViewsFromRows(
    pausedDeps,
    [store.get(uid)!],
    store.viewRows([uid]),
    true
  )
  expect(checkedBack!.wait?.wake?.checkBack).toEqual({
    firedAt: NOW + 4 * 24 * 60 * 60 * 1000
  })
})

it('shows an active PR watch instead of the check-back fallback', async () => {
  const store = BotItemsStore.open(':memory:')
  stores.push(store)
  const { uid } = store.add(
    {
      ownerBotId: AGENT.botId,
      chatId: AGENT.chatId,
      source: { kind: 'home', title: null },
      title: 'Watch PR',
      status: 'working',
      links: [{ kind: 'pr', ref: 'acme/app#10' }]
    },
    AGENT,
    NOW
  )
  store.set(uid, { status: 'waiting', note: 'CI on acme/app#10' }, AGENT, NOW + 1000)
  store.prWatchArm({
    botId: AGENT.botId,
    prSubject: 'acme/app#10',
    itemUid: uid,
    chatId: AGENT.chatId,
    lastEventId: 1,
    now: NOW + 2000
  })
  const join = new BotItemLinkJoin(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: PR links read no worker state.
    {} as never,
    () => ({ pr: {}, issue: { 'acme/app#10': { data: null, fetchedAt: 0 } } }),
    () => []
  )
  const [view] = await botItemViewsFromRows(
    { ...deps, join },
    [store.get(uid)!],
    store.viewRows([uid]),
    true
  )
  expect(view!.wait?.wake).toEqual({ watches: ['acme/app#10'], automations: [] })
  expect(view!.wait?.wake?.checkBack).toBeUndefined()
  expect(view!.wait?.wake?.considerPlanned).toBeUndefined()
})

it('shows an enabled linked automation as the wake source', async () => {
  const store = BotItemsStore.open(':memory:')
  stores.push(store)
  const { uid } = store.add(
    {
      ownerBotId: AGENT.botId,
      chatId: AGENT.chatId,
      source: { kind: 'home', title: null },
      title: 'Wait on automation',
      status: 'working',
      links: [{ kind: 'automation', ref: 'auto-1' }]
    },
    AGENT,
    NOW
  )
  store.set(uid, { status: 'waiting', note: 'CI checks' }, AGENT, NOW + 1000)
  const join = new BotItemLinkJoin(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: automation links read no worker state.
    {} as never,
    () => ({ pr: {}, issue: {} }),
    () => [{ id: 'auto-1', name: 'Watch CI', enabled: true }]
  )
  const [view] = await botItemViewsFromRows(
    { ...deps, join },
    [store.get(uid)!],
    store.viewRows([uid]),
    true
  )
  expect(view!.wait?.wake).toEqual({ watches: [], automations: ['auto-1'] })
  expect(view!.wait?.wake?.checkBack).toBeUndefined()
})
