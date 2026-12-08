// A shared agent's pin orders its owner's list: through the real dispatcher, admission and bot store,
// a teammate's pin is refused and leaves the owner's record as it was, while the owner's desk pins it.
import { afterEach, expect, it } from 'vitest'
import { rig, settleTeammateRig, TEAMMATE } from './teammate-tabs.test-support'

afterEach(settleTeammateRig)

it('refuses a teammate’s pin and keeps the owner’s', async () => {
  const r = await rig()
  const pinnedAt = () => r.profile.getBots().find((bot) => bot.id === TEAMMATE.botId)?.pinnedAt

  const refused = await r.send('mate-desk', 'bots.update', {
    botId: TEAMMATE.botId,
    updates: { pinnedAt: 5 }
  })
  expect(refused.ok).toBe(false)
  if (!refused.ok) {
    expect(refused.error.code).toBe('invalid_argument')
  }
  expect(pinnedAt()).toBeUndefined()

  await r.call('owner-desk', 'bots.update', { botId: TEAMMATE.botId, updates: { pinnedAt: 7 } })
  expect(pinnedAt()).toBe(7)

  const unpin = await r.send('mate-desk', 'bots.update', {
    botId: TEAMMATE.botId,
    updates: { pinnedAt: null }
  })
  expect(unpin.ok).toBe(false)
  expect(pinnedAt()).toBe(7)
})
