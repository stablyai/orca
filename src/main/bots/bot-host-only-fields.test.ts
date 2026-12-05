import { expect, it } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import { botForClient } from './bot-host-only-fields'

// Every RPC answer that carries a bot (bots.list, bots.update, bots.avatar.upload, bots.create,
// bots.lookAround.set and bots.teamShares.*) passes it through botForClient: the read-state intent fences, the
// owner's and each teammate's, stay on the host.
it('gives a client the bot without its intent fences, everything else as saved, through JSON too', () => {
  const visible = {
    id: 'b1',
    name: 'Eng',
    itemsSeen: 41,
    itemActivityMarks: { 'u-1': { seen: 41 } }
  } satisfies Partial<Bot>
  const sent = JSON.parse(
    JSON.stringify(
      botForClient({
        ...visible,
        itemIntentFence: [['win-1', 3]],
        itemIntentFenceBy: { usr_mate: [['mate-win', 2]] }
      })
    )
  )
  expect(sent).toEqual(visible)
  expect(sent).not.toHaveProperty('itemIntentFence')
  expect(sent).not.toHaveProperty('itemIntentFenceBy')
})
