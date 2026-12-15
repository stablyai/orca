import { describe, expect, it } from 'vitest'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import { LocalTurnUi, type PersistedStatusRef } from './turn-ui'

describe('LocalTurnUi', () => {
  it('removes ack once even when ackOn resolves after finishSlot settles', async () => {
    const ack1 = Promise.withResolvers<string>()
    const removedAcks: string[] = []
    const removedStatuses: string[] = []
    const ui = new LocalTurnUi<{ msg: string }, string>({
      ackOn: async () => {
        const handle = await ack1.promise
        return () => void removedAcks.push(handle)
      },
      postStatus: async (slot) => `card_${slot.deliveryIds[0]}`,
      removeStatus: async (_acct, ref) => {
        removedStatuses.push(ref)
      }
    })

    const first = await ui.open({
      accountId: 'acc',
      externalId: 'conv:1',
      deliveryId: 'd1',
      meta: { msg: 'm1' }
    })
    // Settle while ackOn is still pending, then resolve it: cleanup runs exactly once.
    const finishing = ui.finishSlot('conv:1')
    ack1.resolve('rx_1')
    await finishing
    await ui.clearSlotAcks(first)
    expect(removedStatuses).toEqual(['card_d1'])
    expect(removedAcks).toEqual(['rx_1'])
  })

  it('scopes Stop to the bound turnId and prevents a retired status card from cancelling a newer turn', async () => {
    const ui = new LocalTurnUi<null, string>({
      removeStatus: async () => undefined
    })

    const turn1 = await ui.open({
      accountId: 'acc',
      externalId: 'conv:1',
      deliveryId: 'd1',
      existingStatusRef: 'card_1',
      meta: null
    })
    ui.bindTurnId('conv:1', 101)
    expect(ui.resolveStopByToken(turn1.stopToken)).toEqual({ externalId: 'conv:1', turnId: 101 })
    expect(ui.resolveStopByStatus('acc', 'conv:1', 'card_1')).toEqual({
      externalId: 'conv:1',
      turnId: 101
    })

    ui.shiftTurn('conv:1')
    const turn2 = await ui.open({
      accountId: 'acc',
      externalId: 'conv:1',
      deliveryId: 'd2',
      existingStatusRef: 'card_2',
      meta: null
    })
    ui.bindTurnId('conv:1', 202)

    // Retired token is unknown; retired status card keeps its own turnId 101, never 202.
    expect(ui.resolveStopByToken(turn1.stopToken)).toBeUndefined()
    expect(ui.resolveStopByStatus('acc', 'conv:1', 'card_1')).toEqual({
      externalId: 'conv:1',
      turnId: 101
    })
    expect(ui.resolveStopByToken(turn2.stopToken)).toEqual({ externalId: 'conv:1', turnId: 202 })
    expect(ui.resolveStopByStatus('acc', 'conv:1', 'card_2')).toEqual({
      externalId: 'conv:1',
      turnId: 202
    })
  })

  it('throttles activity updates and sweeps only non-live, non-owed persisted statuses', async () => {
    let now = 10_000
    const updates: string[] = []
    const removed: string[] = []
    const persisted: PersistedStatusRef<string>[] = [
      {
        accountId: 'acc',
        externalId: 'conv:old',
        statusRef: 'card_orphan',
        deliveryIds: ['d_done'],
        createdAt: 1_000
      },
      {
        accountId: 'acc',
        externalId: 'conv:owed',
        statusRef: 'card_still_owed',
        deliveryIds: ['d_owed'],
        createdAt: 2_000
      }
    ]
    const ui = new LocalTurnUi<null, string>({
      now: () => now,
      activityThrottleMs: 3_000,
      updateStatus: async (_slot, text) => {
        updates.push(text)
      },
      removeStatus: async (_acct, ref) => {
        removed.push(ref)
      },
      persistStatus: (ref) => {
        persisted.push(ref)
      },
      listPersistedStatuses: (acct) => persisted.filter((p) => p.accountId === acct)
    })

    await ui.open({
      accountId: 'acc',
      externalId: 'conv:live',
      deliveryId: 'd_live',
      existingStatusRef: 'card_live',
      meta: null
    })
    expect(await ui.handleActivity('conv:live', 'Too soon')).toBe(false)
    now += 3_000
    expect(await ui.handleActivity('conv:live', 'Running checks')).toBe(true)
    expect(updates).toEqual(['Running checks'])

    const journal: Pick<ConnectorReplyJournal, 'read'> = {
      read: async () => [
        {
          account: 'acct:acc',
          deliveryId: 'd_owed',
          conversation: { source: 'lark', externalId: 'conv:owed' },
          sessionId: 's1',
          epoch: 'e1',
          messageId: 'd_owed',
          queued: false
        }
      ]
    }
    await ui.sweepOrphans('acc', journal, 'acct:acc')
    expect(removed).toEqual(['card_orphan'])
  })
})
