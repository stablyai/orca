import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { MUTATION_RECEIPT_MAX_ROWS } from '../runtime/orchestration/db/mutation-receipts/mutation-receipt-capacity'
import {
  CONNECTOR_CANCEL_RECEIPT_RESERVE,
  CONNECTOR_PENDING_RECEIPT_LIMIT,
  DeliveryReceipts
} from './external-conversation-delivery-receipts'
import type { ConversationKey, Delivery } from './external-conversation-types'
import { connectorAskerImages, type ConnectorImagePreparation } from './connector-asker-images'
import { runConnectorRequest } from './connector-image-preparation'
import { ConversationChain } from './external-conversation-chain'

const KEY: ConversationKey = { source: 'slack', externalId: 'thread' }
const ORDINARY = {
  callerFingerprint: 'ordinary-user',
  requestId: 'send',
  method: 'orchestration.send',
  payloadHash: 'hash'
}
const never = (): Promise<Delivery> => new Promise(() => {})

const directories: string[] = []
function fileDb(): { path: string; db: OrchestrationDb } {
  const directory = mkdtempSync(join(tmpdir(), 'connector-receipts-'))
  directories.push(directory)
  const path = join(directory, 'orchestration.db')
  return { path, db: new OrchestrationDb(path) }
}

afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

it('leaves no receipt when the polling connection retires during the earlier upload read', async () => {
  const { path, db } = fileDb()
  const stopped = new AbortController()
  const entered = Promise.withResolvers<void>()
  const response = Promise.withResolvers<null>()
  const askerImages = connectorAskerImages({
    read: async () => null,
    store: async () => {
      throw new Error('there is no image to store')
    }
  })
  const run = (
    receipts: DeliveryReceipts,
    read: ConnectorImagePreparation['read'],
    signal: AbortSignal
  ) =>
    runConnectorRequest({
      host: {},
      chain: new ConversationChain(new AbortController().signal),
      receipts,
      askerImages,
      key: KEY,
      deliveryId: 'bare-mention',
      method: 'connector.start',
      payload: ['<@UBOT>'],
      message: {
        text: '<@UBOT>',
        later: [{ text: 'also check the logs', deliveryId: 'follow-up' }],
        imagePreparation: { read, signal, msLeft: () => 10_000 },
        asker: {
          userId: 'U1',
          role: 'owner',
          place: { kind: 'public_channel', id: 'C1' },
          context: [],
          text: '<@UBOT>',
          earlierOwn: {
            messages: [
              {
                text: '',
                at: 1,
                messageRef: 'slack:T1:C1:1.0:1.1',
                files: [{ id: 'FUPLOAD', name: 'image.png', type: 'image/png' }]
              }
            ]
          }
        }
      },
      destination: () => ({ agent: 'claude', bot: { botId: 'bot-1' } }),
      deliver: async () => ({ outcome: 'accepted' })
    })
  const before = run(
    new DeliveryReceipts(() => db),
    async () => {
      entered.resolve()
      return await response.promise
    },
    stopped.signal
  )
  await entered.promise
  try {
    const reopened = new OrchestrationDb(path)
    try {
      const recovered = new DeliveryReceipts(() => reopened)
      await expect(recovered.recorded(KEY, 'bare-mention')).resolves.toBeNull()
      await expect(recovered.recorded(KEY, 'follow-up')).resolves.toBeNull()
      stopped.abort()
      await expect(before).resolves.toEqual({ outcome: 'refused', reason: 'connectors_disabled' })
      await expect(run(recovered, async () => null, new AbortController().signal)).resolves.toEqual(
        {
          outcome: 'accepted'
        }
      )
      await expect(recovered.recorded(KEY, 'bare-mention')).resolves.toEqual({
        outcome: 'accepted'
      })
      await expect(recovered.recorded(KEY, 'follow-up')).resolves.toEqual({
        outcome: 'accepted'
      })
    } finally {
      reopened.close()
    }
  } finally {
    response.resolve(null)
    db.close()
  }
})

describe('DeliveryReceipts ledger capacity', () => {
  it('reserves the head and its follow-up before any work can reach the chat', async () => {
    const { path, db } = fileDb()
    const entered = Promise.withResolvers<void>()
    const writing = Promise.withResolvers<Delivery>()
    const pending = new DeliveryReceipts(() => db).run(
      KEY,
      'head',
      'connector.start',
      ['first request'],
      () => {
        entered.resolve()
        return writing.promise
      },
      [{ deliveryId: 'follow-up', text: 'also check the logs' }]
    )
    await entered.promise
    try {
      const reopened = new OrchestrationDb(path)
      try {
        const restarted = new DeliveryReceipts(() => reopened)
        const unknown = { outcome: 'unknown', reason: 'replayed_after_restart' }
        await expect(restarted.recorded(KEY, 'head')).resolves.toEqual(unknown)
        const repeatAction = async (): Promise<Delivery> => {
          throw new Error('a carried follow-up must never reenter the agent')
        }
        await expect(
          restarted.run(KEY, 'follow-up', 'connector.send', ['also check the logs'], repeatAction)
        ).resolves.toEqual(unknown)
      } finally {
        reopened.close()
      }
    } finally {
      writing.resolve({ outcome: 'unknown', reason: 'writer_failed' })
      await pending
      db.close()
    }
  })

  it('cannot fill orchestration’s ledger with a backlog that outlives the process', async () => {
    const { path, db } = fileDb()
    const receipts = new DeliveryReceipts(() => db)
    const answers: Promise<Delivery>[] = []
    for (let i = 0; i < MUTATION_RECEIPT_MAX_ROWS; i++) {
      answers.push(receipts.run(KEY, String(i), 'connector.send', ['hello'], never))
    }
    await expect(answers[CONNECTOR_PENDING_RECEIPT_LIMIT]).resolves.toEqual({
      outcome: 'refused',
      reason: 'delivery_backlog_full'
    })
    expect(db.countPendingMutationReceipts(['connector:slack'])).toBe(
      CONNECTOR_PENDING_RECEIPT_LIMIT
    )
    db.close()

    // Reopen without starting connectors to model a process restart before connector initialization.
    const reopened = new OrchestrationDb(path)
    expect(reopened.beginMutationReceipt(ORDINARY).disposition).toBe('started')
    reopened.close()
  })

  it('still admits a cancel when sends fill the backlog, within its own reserve', async () => {
    const { db } = fileDb()
    const receipts = new DeliveryReceipts(() => db)
    for (let i = 0; i < CONNECTOR_PENDING_RECEIPT_LIMIT; i++) {
      void receipts.run(KEY, String(i), 'connector.send', ['hello'], never)
    }
    await expect(
      receipts.run(KEY, 'cancel', 'connector.cancel', [], async () => ({ outcome: 'accepted' }))
    ).resolves.toEqual({ outcome: 'accepted' })
    for (let i = 0; i < CONNECTOR_CANCEL_RECEIPT_RESERVE; i++) {
      void receipts.run(KEY, `held-cancel-${i}`, 'connector.cancel', [], never)
    }
    await expect(receipts.run(KEY, 'one-more', 'connector.cancel', [], never)).resolves.toEqual({
      outcome: 'refused',
      reason: 'delivery_backlog_full'
    })
    for (const method of ['connector.send', 'connector.start'] as const) {
      await expect(receipts.run(KEY, method, method, [], never)).resolves.toEqual({
        outcome: 'refused',
        reason: 'delivery_backlog_full'
      })
    }
    expect(db.countPendingMutationReceipts(['connector:slack'])).toBe(
      CONNECTOR_PENDING_RECEIPT_LIMIT + CONNECTOR_CANCEL_RECEIPT_RESERVE
    )
    expect(db.beginMutationReceipt(ORDINARY).disposition).toBe('started')
    db.close()
  })

  it('settles a previous process’s pending deliveries as unknown, without replaying them', async () => {
    const { path, db } = fileDb()
    const before = new DeliveryReceipts(() => db)
    for (let i = 0; i < CONNECTOR_PENDING_RECEIPT_LIMIT; i++) {
      void before.run(KEY, String(i), 'connector.send', ['hello'], never)
    }
    db.beginMutationReceipt(ORDINARY)
    db.close()

    const reopened = new OrchestrationDb(path)
    const after = new DeliveryReceipts(() => reopened)
    let executed = 0
    const execute = async (): Promise<Delivery> => {
      executed++
      return { outcome: 'accepted' }
    }
    await expect(after.run(KEY, '0', 'connector.send', ['hello'], execute)).resolves.toEqual({
      outcome: 'unknown',
      reason: 'replayed_after_restart'
    })
    expect(
      reopened.getMutationReceipt('connector:slack', JSON.stringify(['thread', '0']))?.state
    ).toBe('completed')
    await expect(after.run(KEY, 'new', 'connector.send', ['hello'], execute)).resolves.toEqual({
      outcome: 'accepted'
    })
    expect(executed).toBe(1)
    expect(reopened.countPendingMutationReceipts(['connector:slack'])).toBe(0)
    expect(reopened.getMutationReceipt(ORDINARY.callerFingerprint, ORDINARY.requestId)?.state).toBe(
      'pending'
    )
    reopened.close()
  })
})

describe('DeliveryReceipts.recorded', () => {
  it('replays a result, reads an interrupted delivery as unknown, and runs nothing', async () => {
    const { path, db } = fileDb()
    const receipts = new DeliveryReceipts(() => db)
    await receipts.run(KEY, 'done', 'connector.send', ['hi'], async () => ({ outcome: 'accepted' }))
    void receipts.run(KEY, 'interrupted', 'connector.send', ['hi'], never)
    await receipts.run(KEY, 'refused', 'connector.send', ['hi'], async () => ({
      outcome: 'refused',
      reason: 'agent_not_reachable'
    }))
    db.close()

    const reopened = new OrchestrationDb(path)
    const restarted = new DeliveryReceipts(() => reopened)
    await expect(restarted.recorded(KEY, 'done')).resolves.toEqual({ outcome: 'accepted' })
    await expect(restarted.recorded(KEY, 'interrupted')).resolves.toEqual({
      outcome: 'unknown',
      reason: 'replayed_after_restart'
    })
    await expect(restarted.recorded(KEY, 'refused')).resolves.toBeNull()
    await expect(restarted.recorded(KEY, 'never-received')).resolves.toBeNull()
    reopened.close()
  })
})

describe('DeliveryReceipts.heldByMute', () => {
  it('replays only the same send the mute held, and refuses another payload under its id', async () => {
    const { db } = fileDb()
    const receipts = new DeliveryReceipts(() => db)
    await receipts.run(KEY, 'held', 'connector.mute', ['mute'], async () => ({
      outcome: 'accepted'
    }))
    await receipts.run(KEY, 'sent', 'connector.send', ['hi'], async () => ({ outcome: 'accepted' }))
    await expect(receipts.heldByMute(KEY, 'held', ['mute'])).resolves.toEqual({
      outcome: 'accepted'
    })
    await expect(receipts.heldByMute(KEY, 'held', ['hello'])).resolves.toEqual({
      outcome: 'refused',
      reason: 'delivery_id_reused'
    })
    expect(receipts.heldByMute(KEY, 'sent', ['hi'])).toBeNull()
    db.close()
  })
})
