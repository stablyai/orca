// A message taken into a running turn gives up its card slot in order with that turn's end.
import { describe, expect, it } from 'vitest'
import { LarkConversationTurns } from './lark-conversation-turns'
import { LarkStateStore } from './lark-state-store'
import { createLarkTurnUi } from './lark-status-cards'

const APP = 'cli_a1b2c3d4e5f60001'
const EXTERNAL_ID = `${APP}:omt_1`

describe('LarkConversationTurns.releaseInTurn', () => {
  it('waits for a turn that is ending, and leaves the next turn its own card once its slot is gone', async () => {
    const stateStore = new LarkStateStore(':memory:')
    const getClient = () => null
    const turnUi = createLarkTurnUi({
      stateStore,
      getClient,
      replyInThreadDisabled: new Set(),
      now: () => 1,
      patchThrottleMs: 0
    })
    const turns = new LarkConversationTurns({
      turnUi,
      stateStore,
      getClient,
      getBotNameForApp: () => 'Scout',
      drain: () => {}
    })
    const open = (deliveryId: string, card: string) =>
      turnUi.open({
        accountId: APP,
        externalId: EXTERNAL_ID,
        deliveryId,
        existingStatusRef: card,
        meta: {
          appId: APP,
          botName: 'Scout',
          chatId: 'oc_1',
          isGroup: true,
          inboundMessageId: deliveryId
        }
      })
    const ending = await open('om_1', 'card_1')
    const next = await open('om_2', 'card_2')
    const endMayFinish = Promise.withResolvers<void>()
    const ended = turns.run(EXTERNAL_ID, async () => {
      await endMayFinish.promise
      turnUi.shiftTurn(EXTERNAL_ID, ending)
    })
    const releases = [turns.releaseInTurn(next), turns.releaseInTurn(ending)]
    endMayFinish.resolve()
    await Promise.all([ended, ...releases])

    expect(turnUi.turns.get(EXTERNAL_ID)).toEqual([next])
    expect(next).toMatchObject({ active: true, statusRef: 'card_2', deliveryIds: ['om_2'] })
    expect(stateStore.getPendingStatusCard(APP, 'card_2')?.deliveryIds).toEqual(['om_2'])
    stateStore.close()
  })
})
