import { describe, expect, it } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import { applyBotUpdates, type BotHostUpdates } from '../../shared/rpc-contract/bots-params'
import { chatPolicyChangeText, setBotChatPolicy } from './bot-chat-policy'

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow test stub; the policy reads and writes only the two chat fields.
const bot = (fields: Partial<Bot> = {}) =>
  ({ id: 'b1', name: 'Ranger', members: [], ...fields }) as Bot

/** A controller whose update runs the same merge the host does. */
function controller(initial: Bot) {
  let current = initial
  return {
    get saved() {
      return current
    },
    update: async (_id: string, patch: BotHostUpdates | ((bot: Bot) => BotHostUpdates)) => {
      const updates = typeof patch === 'function' ? patch(current) : patch
      current = applyBotUpdates(current, updates)
      return current
    }
  }
}

describe('setBotChatPolicy', () => {
  it('saves the auto-close choice and says what changed', async () => {
    const bots = controller(bot())
    const { change } = await setBotChatPolicy(bots, 'b1', { autoClose: 'off' })
    expect(bots.saved.chatAutoClose).toBe('off')
    expect(change).toBe('Auto-close turned off')
  })

  it('saves minutes, 0 for never, and null goes back to the host window', async () => {
    const bots = controller(bot())
    expect((await setBotChatPolicy(bots, 'b1', { idleStopMinutes: 10 })).change).toBe(
      'Idle shutdown after 10 minutes'
    )
    expect(bots.saved.chatIdleStopMinutes).toBe(10)
    expect((await setBotChatPolicy(bots, 'b1', { idleStopMinutes: 0 })).change).toBe(
      'Idle shutdown turned off'
    )
    expect(bots.saved.chatIdleStopMinutes).toBe(0)
    expect((await setBotChatPolicy(bots, 'b1', { idleStopMinutes: null })).change).toBe(
      'Idle shutdown follows the host setting'
    )
    expect(bots.saved).not.toHaveProperty('chatIdleStopMinutes')
  })

  it('leaves a field alone that the call does not name', async () => {
    const bots = controller(bot({ chatAutoClose: 'off', chatIdleStopMinutes: 15 }))
    await setBotChatPolicy(bots, 'b1', { idleStopMinutes: 20 })
    expect(bots.saved.chatAutoClose).toBe('off')
    expect(bots.saved.chatIdleStopMinutes).toBe(20)
  })

  it('reports no change when nothing differs', () => {
    expect(chatPolicyChangeText(bot(), bot())).toBe('Chat policy unchanged')
  })
})
