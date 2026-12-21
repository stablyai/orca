import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { BotItemsStore } from './bot-items-store'
import { ItemReminders } from './bot-item-reminders'

it('recovers only opted-in committed events after lost worker response and lost acknowledgement', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'item-reminder-'))
  const path = join(dir, 'items.sqlite')
  const db = new OrchestrationDb(':memory:')
  const botId = 'test-bot'
  const sessionId = '55555555-5555-4555-8555-555555555555'
  const actor = { kind: 'bot', botId, chatId: sessionId } as const
  const binding = {
    workspaceId: 'folder:home',
    sessionId,
    externalId: 'T123:C123:1234567890.123456',
    createdAt: 1
  }
  const scope = { botId, threads: new Map([[sessionId, binding]]) }
  let store = BotItemsStore.open(path)
  const add = () =>
    store.add(
      {
        ownerBotId: botId,
        chatId: sessionId,
        source: { kind: 'thread', title: null },
        title: 'test',
        status: 'working',
        links: []
      },
      actor
    ).uid
  try {
    store.close(add(), 'done', 'before opt-in', actor)
    const uid = add()
    store.reminderScope = scope
    expect(store.pendingReminders(botId)).toEqual([])
    expect(() =>
      store.ownerStatus(
        { uids: [uid, 'missing'], to: 'waiting', note: 'blocked' },
        { kind: 'owner' }
      )
    ).toThrow()
    expect(store.pendingReminders(botId)).toEqual([])
    store.dispose()
    store = BotItemsStore.open(path, {
      committed: () => {
        throw new Error('worker lost after commit')
      }
    })
    store.reminderScope = scope
    expect(() => store.close(uid, 'done', 'ready', actor, undefined, 10)).toThrow(
      'worker lost after commit'
    )
    store.dispose()
    store = BotItemsStore.open(path)
    expect(store.get(uid)?.status).toBe('done')
    expect(store.pendingReminders(botId)).toHaveLength(1)
    const wakes: string[] = []
    let fail = true
    const host = {
      botId,
      db: () => db,
      resolve: () => binding,
      current: async (id: string) => store.get(id),
      recipient: async () => () => ({ id: botId, name: 'TestBot', sessionId }),
      turn: async () => null,
      wake: (to: string) => {
        wakes.push(to)
      },
      outbox: async () => ({
        pendingReminders: async () => store.pendingReminders(botId),
        acknowledgeReminders: async (bot: string, ids: number[]) => {
          if (fail) {
            throw new Error('lost ack')
          }
          store.acknowledgeReminders(bot, ids)
        }
      })
    }
    await expect(new ItemReminders(host).drain(1200010)).rejects.toThrow('lost ack')
    expect(store.pendingReminders(botId)).toHaveLength(1)
    fail = false
    const queue = new ItemReminders(host)
    await Promise.all([queue.drain(1200010), queue.drain(1200010)])
    expect(db.db.prepare('SELECT delivery FROM item_reminders').get()?.delivery).toBe(
      'wake_pending'
    )
    const mail = String(db.db.prepare('SELECT id FROM messages').get()?.id)
    db.markAsRead([mail], { kind: 'session', sessionId })
    await new ItemReminders(host).drain(1200010)
    await queue.drain(1200010)
    expect(store.pendingReminders(botId)).toEqual([])
    expect(wakes).toEqual([`orca_session_id:${sessionId}`])
    expect(db.db.prepare('SELECT uid,delivery FROM item_reminders').all()).toEqual([
      { uid, delivery: 'mailed' }
    ])
    expect(db.db.prepare('SELECT id FROM messages').all()).toHaveLength(1)
  } finally {
    store.dispose()
    db.close()
    await rm(dir, { recursive: true, force: true })
  }
})
