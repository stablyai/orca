import { describe, expect, it } from 'vitest'
import { LocalTurnUi } from './turn-ui'

describe('LocalTurnUi', () => {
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
    expect(ui.resolveStopByToken('other', turn1.stopToken)).toBeUndefined()
    expect(ui.resolveStopByToken('acc', turn1.stopToken)).toEqual({
      externalId: 'conv:1',
      turnId: 101
    })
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
    expect(ui.resolveStopByToken('acc', turn1.stopToken)).toBeUndefined()
    expect(ui.resolveStopByStatus('acc', 'conv:1', 'card_1')).toEqual({
      externalId: 'conv:1',
      turnId: 101
    })
    expect(ui.resolveStopByToken('acc', turn2.stopToken)).toEqual({
      externalId: 'conv:1',
      turnId: 202
    })
    expect(ui.resolveStopByStatus('acc', 'conv:1', 'card_2')).toEqual({
      externalId: 'conv:1',
      turnId: 202
    })
  })
})
