import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { BotItemEventSchema } from '../../../shared/bots/bot-item-schema'
import { eventViewOf } from './bot-items-rows'
import { BotItemsStore } from './bot-items-store'
import { withStatusWrite } from '../../runtime/rpc/methods/bots-item-status-writes'
import { CustomStatuses, readStatusBackup } from '../../../shared/bots/items/bot-item-custom-status'

it('keeps a custom open status across restart and clears it on a real move', () => {
  const root = mkdtempSync(join(tmpdir(), 'item-status-'))
  const path = join(root, 'items.sqlite')
  const actor = { kind: 'bot', botId: 'demo', chatId: 'home' } as const
  const owner = { kind: 'owner' } as const
  let store = BotItemsStore.open(path)
  try {
    const add = (title: string) =>
      store.add(
        {
          ownerBotId: 'demo',
          chatId: 'home',
          source: { kind: 'home', title: null },
          title,
          status: 'planned',
          links: []
        },
        actor
      ).uid
    const uid = add('Brief')
    const plan = add('Plan')
    expect(store.get(uid)?.customStatus).toBeUndefined()
    store.set(uid, { status: 'planned', customStatus: 'ready' }, actor)
    store.dispose()
    store = BotItemsStore.open(path)
    expect(store.get(uid)?.customStatus).toBe('ready')
    const list = (word: string) =>
      store
        .list({ botId: 'demo', statuses: ['planned'], exactStatuses: [word], limit: 5 })
        .items.map((i) => i.uid)
    expect(list('ready')).toEqual([uid])
    expect(list('planned')).toEqual([plan])
    expect(
      store.list({ botId: 'demo', statuses: ['planned'], splitCustomCounts: true, limit: 1 }).counts
    ).toEqual({ ready: 1, planned: 1 })
    expect(store.nextWaitingCheckBackAt(['demo'])).toBeNull()
    store.ownerStatus(
      { uids: [uid], to: 'planned', customStatus: 'idea', customBotId: 'demo' },
      owner
    )
    expect(store.get(uid)?.customStatus).toBe('idea')
    expect(store.set(uid, { status: 'planned', customStatus: 'idea' }, actor).unchanged).toBe(true)
    expect(() =>
      store.set(uid, { expectedVersion: 1, status: 'planned', customStatus: 'ready' }, actor)
    ).toThrow()
    expect(() =>
      store.ownerStatus(
        { uids: [uid], to: 'planned', customStatus: 'ready', customBotId: 'other' },
        owner
      )
    ).toThrow()
    expect(store.get(uid)?.customStatus).toBe('idea')
    store.ownerStatus({ uids: [uid], to: 'planned' }, owner)
    expect(store.get(uid)?.customStatus).toBeUndefined()
    store.ownerStatus({ uids: [uid], to: 'needs_you' }, owner)
    expect(() => store.set(uid, { status: 'planned', customStatus: 'ready' }, actor)).toThrow()
    expect(store.get(uid)?.status).toBe('needs_you')
    store.ownerStatus({ uids: [plan], to: 'waiting', note: 'Review' }, owner)
    expect(store.nextWaitingCheckBackAt(['demo'])).not.toBeNull()
    store.set(plan, { status: 'planned', customStatus: 'ready' }, actor)
    expect(store.nextWaitingCheckBackAt(['demo'])).toBeNull()
    store.ownerStatus({ uids: [plan], to: 'done' }, owner)
    expect(store.get(plan)?.customStatus).toBeUndefined()
    expect(store.get(plan)?.closedAt).not.toBeNull()
    store.ownerStatus(
      { uids: [plan], to: 'planned', customStatus: 'ready', customBotId: 'demo' },
      owner
    )
    store.reassign(plan, { kind: 'bot', botId: 'other', name: 'Other' }, owner)
    expect(store.get(plan)?.customStatus).toBeUndefined()
  } finally {
    store.dispose()
    rmSync(root, { recursive: true, force: true })
  }
})
it('rejects duplicate, reserved and misleading status names', () => {
  const row = { name: 'Ready to share', key: 'ready-to-share', color: 'green' }
  expect(CustomStatuses.safeParse([row]).success).toBe(true)
  expect(CustomStatuses.safeParse([row, row]).success).toBe(false)
  for (const bad of [
    { ...row, key: 'planned' },
    { ...row, name: 'Needs you' },
    { ...row, color: 'url(x)' }
  ]) {
    expect(CustomStatuses.safeParse([bad]).success).toBe(false)
  }
})

it('orders archive after a pending commit and releases the queue on failure', async () => {
  const gate = Promise.withResolvers<void>()
  const order: string[] = []
  const commit = withStatusWrite('demo', async () => {
    await gate.promise
    order.push('commit')
  })
  const archive = withStatusWrite('demo', async () => {
    order.push('archive')
    throw new Error('stale')
  })
  await withStatusWrite('other', async () => order.push('other'))
  expect(order).toEqual(['other'])
  gate.resolve()
  await commit
  await expect(archive).rejects.toThrow('stale')
  await withStatusWrite('demo', async () => order.push('retry'))
  expect(order).toEqual(['other', 'commit', 'archive', 'retry'])
})

it('restores only valid definitions for this bot, retaining order and renamed keys', () => {
  const itemStatuses = [
    { key: 'brief', name: 'Prepared', color: 'green', icon: 'star', archived: true },
    { key: 'idea', name: 'Idea', color: 'blue' }
  ]
  const text = JSON.stringify({ botId: 'demo', itemStatuses })
  expect(readStatusBackup('demo', text)).toEqual(itemStatuses)
  expect(readStatusBackup('other', text)).toBeNull()
  expect(readStatusBackup('demo', text.replace('green', 'red'))).toBeNull()
  expect(readStatusBackup('demo', text.replace('star', 'unknown'))).toBeNull()
  expect(readStatusBackup('demo', '{')).toBeNull()
})

it.each([
  ['ready', 'waiting'],
  ['ready', 'working'],
  ['ready', 'done'],
  ['planned', 'waiting'],
  ['planned', 'working'],
  ['planned', 'done']
])('serializes the original status in stored history from %s to %s', (from, to) => {
  const store = BotItemsStore.open(':memory:')
  const actor = { kind: 'bot', botId: 'demo', chatId: 'home' } as const
  try {
    const { uid } = store.add(
      {
        ownerBotId: actor.botId,
        chatId: actor.chatId,
        source: { kind: 'home', title: null },
        title: 'Brief',
        status: 'planned',
        links: []
      },
      actor
    )
    if (from === 'ready') {
      store.set(uid, { status: 'planned', customStatus: from }, actor)
    }
    if (to === 'waiting') {
      store.set(uid, { status: 'waiting', note: 'Await feedback' }, actor)
    } else if (to === 'working') {
      store.linkStartedWorker(uid, 'ctx_test', actor)
    } else {
      store.close(uid, 'done', undefined, actor)
    }
    const event = store.events(uid, 0, 20).findLast((entry) => entry.kind === 'status')!
    const wire = BotItemEventSchema.parse(JSON.parse(JSON.stringify(eventViewOf(event))))
    expect(wire.data).toMatchObject({ from: 'planned', to })
    if (from === 'planned') {
      expect(wire.data).not.toHaveProperty('fromCustom')
    } else {
      expect(wire.data.fromCustom).toBe(from)
    }
    expect(store.get(uid)?.customStatus).toBeUndefined()
  } finally {
    store.dispose()
  }
})
