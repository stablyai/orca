import { expect, it } from 'vitest'
import { larkRequests, noteLarkRequest, noteLarkTurn } from './lark-own-answers'

const EXT = 'cli_a1b2c3d4e5f60001:omt_alpha'
const interim = (turnStartedAt: number) =>
  larkRequests(
    {
      conversation: { source: 'lark', externalId: EXT },
      fill: { answerDeliveryId: 'post:1', turnStartedAt }
    },
    ['post:1']
  )

it('credits an interim reply to everyone in its turn, also under a new date, and not to the next', () => {
  noteLarkTurn(EXT, 1, ['om_1'])
  noteLarkRequest(EXT, 'om_2')
  noteLarkTurn(EXT, 7, ['om_1'])
  expect(interim(7)).toEqual(['om_1', 'om_2'])
  noteLarkTurn(EXT, 9, ['om_2'])
  expect(interim(9)).toEqual(['om_2'])
  expect(interim(12)).toEqual([])
})
