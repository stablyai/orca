import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { inProcessWorker } from '../../worker-threads/in-process-worker.test-fixture'
import { BotsDbWorkerClient } from '../db-worker/bots-db-worker-client'
import { closeBotsDbStores, handleBotsDbRequest } from '../db-worker/bots-db-worker-entry'
import { expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { BotItemsStore } from './bot-items-store'
import { actAsBot } from '../../runtime/rpc/methods/connectors/connector-act'
import { CONNECTOR_METHODS } from '../../runtime/rpc/methods/connectors/connector'
import { ItemReminders } from './bot-item-reminders'

vi.mock('../chats/bot-session-tabs', () => ({
  botOfSession: () => ({ id: 'test-bot', name: 'TestBot' })
}))
vi.mock('../../runtime/rpc/methods/orchestration/messaging/bot-recipient', () => ({
  readBotTurn: async () => ({ turn: { askers: [] } })
}))

it('recovers committed reminders once and only closes on evidence for that posted reply', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'item-verify-'))
  const file = join(dir, 'orchestration.db')
  const db = new OrchestrationDb(file)
  const worker = new BotsDbWorkerClient(inProcessWorker(handleBotsDbRequest).factory)
  const botId = 'test-bot'
  const sessionId = '55555555-5555-4555-8555-555555555555'
  const actor = { kind: 'bot', botId, chatId: sessionId } as const
  const binding = {
    sessionId,
    workspaceId: 'folder:home',
    externalId: 'T123:C123:1234567890.123456',
    createdAt: 1
  }
  let live = binding
  let mailIds: string[] | null = []
  let observedAt = 1
  const wakes: string[] = []
  const host = {
    db: () => db,
    store: worker.reminders(file),
    botId,
    resolve: () => live,
    removed: () => live.createdAt !== binding.createdAt,
    current: async (uid: string, event: number) => store.getForReminder(uid, event),
    recipient: async () => () => ({ id: botId, name: 'TestBot', sessionId }),
    turn: async () => {
      await Promise.resolve()
      return mailIds && { id: String(observedAt), observedAt, mailIds, exclusive: true }
    },
    wake: (to: string) => {
      wakes.push(to)
    }
  }
  const store: BotItemsStore = BotItemsStore.open(':memory:', {
    committed: (signal) => queue.committed(signal)
  })
  store.reminderScope = { botId, threads: new Map([[sessionId, binding]]) }
  let queue: ItemReminders = new ItemReminders(host)
  try {
    const { uid } = store.add(
      {
        ownerBotId: botId,
        chatId: sessionId,
        source: { kind: 'thread', title: null },
        title: 'secret',
        status: 'working',
        links: []
      },
      actor
    )
    expect(() =>
      store.ownerStatus({ uids: [uid, 'missing'], to: 'waiting' }, { kind: 'owner' })
    ).toThrow()
    store.set(uid, { status: 'needs_you', comment: 'superseded' }, actor, 1)
    const item = store.set(
      uid,
      {
        status: 'needs_you',
        askedInConversation: sessionId,
        ask: {
          questions: [
            { prompt: 'Which day?', options: [] },
            { prompt: 'Which city?', options: [] }
          ]
        }
      },
      actor,
      10
    )
    const eventId = item.eventId!
    const verification = () =>
      db.db
        .prepare('SELECT verification FROM item_reminders WHERE uid=? AND event=?')
        .get(uid, eventId)?.verification
    store.comment(uid, 'later note', actor)
    await queue.drain(1200009)
    expect(wakes).toEqual([])
    db.db.exec(
      "CREATE TRIGGER fail BEFORE INSERT ON messages BEGIN SELECT RAISE(ABORT,'fail'); END"
    )
    await queue.drain(1200010)
    expect(wakes).toEqual([])
    expect(db.db.prepare('SELECT id FROM messages').all()).toEqual([])
    expect(
      db.db.prepare("SELECT delivery FROM item_reminders WHERE delivery != 'stale'").get()
    ).toEqual({
      delivery: 'wake_pending'
    })
    db.db.exec('DROP TRIGGER fail')
    queue = new ItemReminders({
      ...host,
      wake: async () => {
        await Promise.resolve()
        throw new Error('wake unavailable')
      }
    })
    await queue.drain(1200010)
    expect(
      db.db.prepare("SELECT delivery FROM item_reminders WHERE delivery != 'stale'").all()
    ).toEqual([{ delivery: 'wake_pending' }])
    queue = new ItemReminders(host)
    await Promise.all([queue.drain(1200010), queue.drain(1200010)])
    expect(wakes).toEqual([`orca_session_id:${sessionId}`])
    const row = db.db.prepare('SELECT * FROM messages').get()!
    expect(row.body).not.toContain('secret')
    expect(row.body).toContain(
      'https://app.slack.com/client/T123/C123/thread/C123-1234567890.123456'
    )
    expect(row.from_handle).toBe('orca:items')
    expect(() =>
      db.messages.insertMessage({
        from: 'orca:items',
        to: String(row.to_handle),
        subject: 'spoof',
        payload: String(row.payload)
      })
    ).toThrow()
    expect(db.db.prepare('SELECT id FROM messages').all()).toHaveLength(1)
    expect(JSON.parse(String(row.payload))).toMatchObject({ reminder: { eventId, itemId: uid } })
    mailIds = [String(row.id)]
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the fixture supplies the connector.reply ports and a synthetic cloud.
    const reply = CONNECTOR_METHODS.find((method) => method.name === 'connector.reply')!
      .handler as (params: unknown, context: unknown) => Promise<unknown>
    const post = (
      status: string,
      caller: string,
      replyId = 'reply',
      messageId = 'message',
      text = 'interim result'
    ) =>
      reply(
        { sessionId, replyId, text },
        {
          orchestrationCaller: { sessionId: caller, workspaceId: binding.workspaceId },
          runtime: {
            parts: {
              orchestration: { getOrchestrationDb: () => db },
              bots: {
                botItems: { reminders: queue },
                records: {
                  enabled: () => true,
                  list: () => [{ id: botId, folderWorkspaceId: 'home' }]
                },

                getExternalConversationSeam: () => ({
                  replyTarget: () => ({
                    key: { source: 'slack', externalId: binding.externalId },
                    bot: { kind: 'bot', botId },
                    worktreeId: binding.workspaceId,
                    turnId: 2
                  })
                }),
                getConnectorCloud: () => ({
                  cloudFeatures: () => new Set(),
                  reply: async () => ({ ok: true, value: { status, messageId } })
                })
              }
            }
          }
        }
      )
    await post('queued', sessionId)
    await post('posted', 'another')
    mailIds.push('second')
    await post('posted', sessionId)
    expect(db.db.prepare('SELECT * FROM item_reply_receipts').all()).toEqual([])
    mailIds.pop()
    observedAt = Number.MAX_SAFE_INTEGER
    await post('posted', sessionId, 'another-turn')
    expect(db.db.prepare('SELECT * FROM item_reply_receipts').all()).toEqual([])
    observedAt = 1
    await post('posted', sessionId)
    await post('posted', sessionId)
    expect(db.db.prepare('SELECT message,reply FROM item_reply_receipts').all()).toEqual([
      { message: 'message', reply: 'reply' }
    ])
    expect(verification()).toBe('pending_verification')
    const full = '1. Which day?\n\n2. Which city?'
    const root = 'slack:T123:C123:1234567890.123456'
    const id = '1234567891.123456'
    const read = async (text: string, app = true, ref = root, caller = sessionId, message = id) => {
      const result = {
        target: { ref },
        messages: [{ ref: `slack:T123:C123:${message}`, app, text }]
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the read action's bot, thread and synthetic transport are needed.
      const context = {
        orchestrationCaller: { sessionId: caller },
        runtime: {
          parts: {
            orchestration: { getOrchestrationDb: () => db },
            bots: {
              records: { enabled: () => true, list: () => [{ id: botId }] },

              botItems: { reminders: queue },
              lookAround: { botOfTidyUp: () => null, botOfLook: () => null },
              getConnectorCloud: () => ({
                cloudFeatures: () => new Set(['actions']),
                status: () => 'ready',
                call: async () => ({ ok: true, value: { ok: true, result } })
              }),
              getExternalConversationSeam: () => ({
                replyTarget: () => ({
                  key: { source: 'slack', externalId: binding.externalId },
                  bot: { kind: 'bot', botId },
                  turnId: 2
                })
              })
            }
          }
        }
      } as unknown as Parameters<typeof actAsBot>[1]
      await actAsBot({ sessionId, verb: 'read', ref, args: {} }, context)
    }
    await post('posted', sessionId, 'partial', '1234567891.000000', 'Which day?')
    await read('Which day?', true, root, sessionId, '1234567891.000000')
    expect(verification()).toBe('pending_verification')
    await post('posted', sessionId, 'complete', id, full)
    expect(verification()).toBe('pending_verification')
    await read(full, false)
    await read(full, true, 'slack:T123:C123:1234567890.999999')
    await read(full, true, root, 'another')
    await read(full, true, root, sessionId, '1234567899.123456')
    await read('Which day?')
    expect(verification()).toBe('pending_verification')
    db.db.exec("UPDATE item_reminders SET delivery='wake_pending' WHERE delivery='mailed'")
    await read(full)
    expect(await queue.drain(1200010)).toBeUndefined()
    expect(verification()).toBe('covered')
    store.set(uid, { status: 'needs_you', comment: 'echo' }, actor, 20)
    await queue.drain(1200020)
    expect(wakes).toHaveLength(1)
    mailIds = null
    const unknown = store.set(uid, { status: 'needs_you', comment: 'unknown' }, actor, 21)
    expect(await queue.drain(1200021)).toBeUndefined()
    expect(
      db.db.prepare('SELECT delivery FROM item_reminders WHERE event=?').get(unknown.eventId)
        ?.delivery
    ).toBe('origin_unknown')
    expect(wakes).toHaveLength(1)
    mailIds = [String(row.id)]
    const late = store.set(
      uid,
      { status: 'needs_you', comment: 'feedback before turn changed' },
      actor,
      21
    )
    observedAt = 22
    mailIds = []
    expect(await queue.drain(1200021)).toBeUndefined()
    expect(
      db.db.prepare('SELECT delivery FROM item_reminders WHERE event=?').get(late.eventId)?.delivery
    ).toBe('origin_unknown')
    expect(wakes).toHaveLength(1)
    const independent = store.set(uid, { status: 'needs_you', comment: 'new turn' }, actor, 23)
    await queue.drain(1200023)
    expect(
      db.db.prepare('SELECT delivery FROM item_reminders WHERE event=?').get(independent.eventId)
        ?.delivery
    ).toBe('wake_pending')
    expect(wakes).toHaveLength(2)
    store.ownerStatus({ uids: [uid], to: 'done' }, { kind: 'owner' }, 30)
    await queue.drain(1200030)
    expect(
      db.db
        .prepare("SELECT id FROM messages WHERE read=0 AND delivery_contract='current_delivery'")
        .all()
    ).toHaveLength(2)
    live = { ...binding, createdAt: 2 }
    expect(await queue.drain(1200030)).toBeUndefined()
    expect(wakes).toHaveLength(3)
    expect(
      db.db
        .prepare("SELECT id FROM messages WHERE read=0 AND delivery_contract='current_delivery'")
        .all()
    ).toEqual([{ id: row.id }])
  } finally {
    store.dispose()
    worker.dispose()
    closeBotsDbStores()
    db.close()
    await rm(dir, { recursive: true, force: true })
  }
})
