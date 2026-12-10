import { describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../../../shared/bot-types'
import { applyBotUpdates, type BotHostUpdates } from '../../../../shared/rpc-contract/bots-params'
import { makeTestBot } from '../../../bots/bot.test-fixture'
import type { RpcContext } from '../core'

const sync = vi.hoisted(() => vi.fn(async () => {}))
vi.mock('../../../bots/bot-launch-sync', () => ({ syncBotLaunchOptions: sync }))

const { updateBot } = await import('./bots-update')

describe('updateBot launch sync', () => {
  it("hands the sync the copy a bot ran as, so its previous options are the copy's", async () => {
    let saved = makeTestBot({
      id: 'bot-1',
      agent: 'claude',
      agentCopy: 'claude.haiku',
      launch: { model: 'claude-sonnet-4-6' }
    })
    const update = async (_id: string, edit: (current: Bot) => BotHostUpdates | null) => {
      const updates = edit(saved)
      saved = updates ? applyBotUpdates(saved, updates) : saved
      return saved
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: updateBot reads only bots.update for a launch-only change.
    const ctx = { runtime: { bots: { update } } } as unknown as RpcContext
    await updateBot({ botId: 'bot-1', updates: { launch: { model: 'claude-opus-4-6' } } }, ctx)
    expect(sync).toHaveBeenCalledWith(ctx.runtime, 'bot-1', 'claude', {
      agent: 'claude',
      launch: { model: 'claude-sonnet-4-6' },
      agentCopy: 'claude.haiku'
    })
  })
})
