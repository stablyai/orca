import { describe, expect, it } from 'vitest'
import type { ConnectorReplyJournal } from '../connector-cloud/connector-reply-outbox'
import { LocalTurnUi, type PersistedStatusRef } from './turn-ui'

describe('LocalTurnUi', () => {
  it('removes status when finishSlot settles', async () => {
    const removedStatuses: string[] = []
    const ui = new LocalTurnUi<{ msg: string }, string>({
      postStatus: async (slot) => `card_${slot.deliveryIds[0]}`,
      removeStatus: async (_acct, ref) => {
        removedStatuses.push(ref)
      }
    })

    await ui.open({
      accountId: 'acc',
      externalId: 'conv:1',
      deliveryId: 'd1',
      meta: { msg: 'm1' }
    })
    await ui.finishSlot('conv:1')
    expect(removedStatuses).toEqual(['card_d1'])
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
      { statusRef: 'card_orphan', deliveryIds: ['d_done'] },
      { statusRef: 'card_still_owed', deliveryIds: ['d_owed'] }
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
      persistStatus: (slot, statusRef) => {
        persisted.push({ statusRef, deliveryIds: [...slot.deliveryIds] })
      },
      listPersistedStatuses: () => persisted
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

  it('tries a held status again at the next step when posting it failed', async () => {
    const refs = [undefined, 'card_1', 'card_2']
    const ui = new LocalTurnUi<null>({
      postStatus: async () => refs.shift(),
      removeStatus: async () => {}
    })
    const slot = await ui.open({
      accountId: 'acc',
      externalId: 'conv',
      deliveryId: 'd1',
      meta: null,
      held: true
    })
    expect(refs).toHaveLength(3)
    await ui.show('conv')
    expect(slot.statusRef).toBeUndefined()
    await ui.show('conv')
    await ui.show('conv')
    expect(slot.statusRef).toBe('card_1')
    expect(refs).toEqual(['card_2'])
  })
})
