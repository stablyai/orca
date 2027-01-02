import SyncDatabase from '../../sqlite/sync-database'
import { inProcessWorker } from '../../worker-threads/in-process-worker.test-fixture'
import { BotsDbWorkerClient } from '../db-worker/bots-db-worker-client'
import { closeBotsDbStores, handleBotsDbRequest } from '../db-worker/bots-db-worker-entry'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { BotItemsStore } from './bot-items-store'
import { ItemReminders } from './bot-item-reminders'

it('recovers only opted-in committed events after lost worker response and lost acknowledgement', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'item-reminder-'))
  const path = join(dir, 'items.sqlite')
  const file = join(dir, 'orchestration.db')
  const db = new OrchestrationDb(file)
  const worker = new BotsDbWorkerClient(inProcessWorker(handleBotsDbRequest).factory)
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
    const retries: (string | undefined)[] = []
    let fail = true
    const host = {
      botId,
      db: () => db,
      store: worker.reminders(file),
      resolve: () => binding,
      current: async (id: string) => store.get(id),
      recipient: async () => () => ({ id: botId, name: 'TestBot', sessionId }),
      turn: async () => null,
      wake: (to: string, retryId?: string) => {
        retries.push(retryId)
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
    await host.store.pending(botId)
    db.db.exec(
      "CREATE TRIGGER fail_record BEFORE INSERT ON item_reminders BEGIN SELECT RAISE(ABORT,'record failed'); END"
    )
    await expect(new ItemReminders(host).drain(1200010)).rejects.toThrow('record failed')
    expect(store.pendingReminders(botId)).toHaveLength(1)
    expect(wakes).toEqual([])
    db.db.exec('DROP TRIGGER fail_record')
    await expect(new ItemReminders(host).drain(1200010)).rejects.toThrow('lost ack')
    expect(store.pendingReminders(botId)).toHaveLength(1)
    fail = false
    const unavailable = new ItemReminders({ ...host, recipient: async () => () => null })
    let due: number | undefined = 1200010
    for (let attempt = 0; attempt < 6; attempt++) {
      expect(due).toBeDefined()
      due = await unavailable.drain(due)
    }
    expect(due).toBeUndefined()
    expect(db.db.prepare('SELECT delivery FROM item_reminders').get()?.delivery).toBe('waiting')
    const queue = new ItemReminders(host)
    await Promise.all([queue.drain(1200010), queue.drain(1200010)])
    expect(db.db.prepare('SELECT delivery FROM item_reminders').get()?.delivery).toBe(
      'wake_pending'
    )
    const mail = String(db.db.prepare('SELECT id FROM messages').get()?.id)
    expect(
      db.db.prepare("SELECT name FROM sqlite_master WHERE name='retire_stale_item_reminder'").all()
    ).toEqual([])
    db.db.exec(
      "CREATE TRIGGER fail_retire BEFORE UPDATE OF delivery_contract ON messages BEGIN SELECT RAISE(ABORT,'retire failed'); END"
    )
    await expect(host.store.stale(mail)).rejects.toThrow('retire failed')
    db.db.exec('DROP TRIGGER fail_retire')
    expect(db.db.prepare('SELECT delivery FROM item_reminders').get()?.delivery).toBe(
      'wake_pending'
    )
    expect(db.db.prepare('SELECT read,delivery_contract FROM messages').get()).toEqual({
      read: 0,
      delivery_contract: 'current_delivery'
    })
    due = 1200010
    for (let attempt = 0; attempt < 6; attempt++) {
      due = await queue.drain(due)
    }
    expect(due).toBeUndefined()
    await queue.drain(99999999)
    expect(wakes).toHaveLength(6)
    expect(db.db.prepare('SELECT delivery FROM item_reminders').get()?.delivery).toBe(
      'wake_pending'
    )
    queue.start(botId, 'other-session')
    await queue.drain(99999999)
    expect(wakes).toHaveLength(6)
    queue.start(botId, sessionId)
    await queue.drain(99999999)
    queue.stop()
    expect(wakes).toHaveLength(7)
    db.db.prepare("UPDATE messages SET delivered_at=datetime('now') WHERE id=?").run(mail)
    const recovered = new ItemReminders(host)
    await recovered.drain(99999999)
    expect(wakes).toHaveLength(7)
    expect(db.db.prepare('SELECT delivery FROM item_reminders').get()?.delivery).toBe(
      'wake_pending'
    )
    db.inbox.markAsRead([mail], { kind: 'session', sessionId })
    await recovered.drain(99999999)
    await new ItemReminders(host).drain(1200010)
    expect(store.pendingReminders(botId)).toEqual([])
    expect(retries).toEqual([undefined, ...Array(6).fill(mail)])
    expect(wakes).toEqual(Array(7).fill(`orca_session_id:${sessionId}`))
    expect(db.db.prepare('SELECT uid,delivery FROM item_reminders').all()).toEqual([
      { uid, delivery: 'mailed' }
    ])
    await host.store.stale(mail)
    expect(db.db.prepare('SELECT id,read,delivery_contract FROM messages').all()).toEqual([
      { id: mail, read: 1, delivery_contract: 'current_delivery' }
    ])
  } finally {
    store.dispose()
    worker.dispose()
    closeBotsDbStores()
    db.close()
    await rm(dir, { recursive: true, force: true })
  }
})

it('opens old reminder databases before a messages rebuild and again with reminders disabled', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'item-migrate-'))
  const file = join(dir, 'orchestration.db')
  try {
    const seed = new SyncDatabase(file)
    seed.exec(`PRAGMA user_version=1;
  CREATE TABLE messages(id TEXT,from_handle TEXT,to_handle TEXT,subject TEXT,body TEXT,type TEXT,priority TEXT,thread_id TEXT,payload TEXT,read INTEGER,sequence INTEGER PRIMARY KEY,created_at TEXT);
  INSERT INTO messages VALUES('mail','orca:items','chat','subject','original','status','normal',NULL,NULL,0,1,'2020-01-01');
  CREATE TABLE item_reminders(mail TEXT PRIMARY KEY,uid TEXT,event INTEGER,bot TEXT,facts TEXT,due INTEGER,delivery TEXT,covered_by TEXT,verification TEXT,UNIQUE(uid,event));
  INSERT INTO item_reminders VALUES('mail','item',1,'bot','{}',1,'wake_pending',NULL,'pending_verification');`)
    const trigger = `CREATE TRIGGER retire_stale_item_reminder AFTER UPDATE OF delivery ON item_reminders
  WHEN NEW.delivery='stale' AND OLD.delivery='wake_pending' BEGIN
  UPDATE messages SET delivery_contract='audit_only' WHERE id=NEW.mail AND from_handle='orca:items' AND read=0 AND delivery_contract='current_delivery'; END;`
    seed.exec(trigger)
    seed.close()
    for (let i = 0; i < 3; i++) {
      const db = new OrchestrationDb(file)
      try {
        expect(
          db.db
            .prepare("SELECT name FROM sqlite_master WHERE name='retire_stale_item_reminder'")
            .all()
        ).toEqual([])
        expect(db.db.prepare('SELECT id,body,read FROM messages').all()).toEqual([
          { id: 'mail', body: 'original', read: 0 }
        ])
        expect(db.db.prepare('SELECT mail,delivery FROM item_reminders').all()).toEqual([
          { mail: 'mail', delivery: 'wake_pending' }
        ])
        if (i === 0) {
          db.db.exec(trigger)
        }
      } finally {
        db.close()
      }
    }
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

it.each(['resetMessages', 'resetAll', 'resetDuringClaim'] as const)(
  'does not recreate unread mail after %s',
  async (reset) => {
    const dir = await mkdtemp(join(tmpdir(), 'item-reset-'))
    const file = join(dir, 'orchestration.db')
    let db = new OrchestrationDb(file)
    const worker = new BotsDbWorkerClient(inProcessWorker(handleBotsDbRequest).factory)
    const sessionId = '55555555-5555-4555-8555-555555555555'
    const binding = {
      workspaceId: 'folder:home',
      sessionId,
      externalId: 'T123:C123:1234567890.123456',
      createdAt: 1
    }
    const botId = 'test-bot'
    const store = BotItemsStore.open(':memory:')
    const wakes: string[] = []
    const host = {
      botId,
      db: () => db,
      store: worker.reminders(file),
      resolve: () => binding,
      current: async (uid: string) => store.get(uid),
      recipient: async () => () => ({ id: botId, name: 'TestBot', sessionId }),
      turn: async () => null,
      wake: (to: string) => {
        wakes.push(to)
      }
    }
    try {
      store.reminderScope = { botId, threads: new Map([[sessionId, binding]]) }
      const actor = { kind: 'bot', botId, chatId: sessionId } as const
      const { uid } = store.add(
        {
          ownerBotId: botId,
          chatId: sessionId,
          source: { kind: 'thread', title: null },
          title: 'test',
          status: 'working',
          links: []
        },
        actor
      )
      store.close(uid, 'done', 'ready', actor, undefined, 10)
      const event = store.pendingReminders(botId)[0]!
      const queue = new ItemReminders(host)
      queue.committed(event)
      await queue.drain(1200010)
      expect(wakes).toHaveLength(1)
      db.resets.resetTasks()
      expect(db.db.prepare('SELECT read FROM messages').all()).toEqual([{ read: 0 }])
      if (reset === 'resetDuringClaim') {
        const racing = new ItemReminders({
          ...host,
          current: async (id: string) => {
            db.resets.resetMessages()
            return store.get(id)
          }
        })
        await racing.drain(1200010)
        expect(db.db.prepare('SELECT id FROM messages').all()).toEqual([])
      } else {
        db.resets[reset]()
      }
      closeBotsDbStores()
      db.close()
      db = new OrchestrationDb(file)
      const reopened = new ItemReminders(host)
      reopened.committed(event)
      await reopened.drain(1200010)
      expect(db.db.prepare('SELECT id FROM messages').all()).toEqual([])
      expect(wakes).toHaveLength(1)
      expect(db.db.prepare('SELECT delivery,verification FROM item_reminders').all()).toEqual([
        { delivery: 'reset', verification: 'pending_verification' }
      ])
    } finally {
      store.dispose()
      worker.dispose()
      closeBotsDbStores()
      db.close()
      await rm(dir, { recursive: true, force: true })
    }
  }
)
