// `bots.update` and the bot's preferred Feishu/Lark app: only an app the bot is actually bound to,
// and only the owner chooses it (a teammate's copy may not change connector bindings).
import { describe, expect, it } from 'vitest'
import type { Bot } from '../../../../shared/bot-types'
import { applyBotUpdates } from '../../../../shared/rpc-contract/bots-params'
import { makeTestBot } from '../../../bots/bot.test-fixture'
import type { RpcContext } from '../core'
import { updateBot } from './bots-update'

const APP_A = 'cli_a1b2c3d4e5f60001'
const APP_B = 'cli_b1b2c3d4e5f60002'

function ownerContext(bot: Bot): { ctx: RpcContext; saved: () => Bot } {
  let saved = bot
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a preference change only reaches these runtime ports (no launch, skills or project work).
  const ctx = {
    runtime: {
      bots: {
        list: () => [saved],
        update: async (_botId: string, edit: (current: Bot) => Partial<Bot>) => {
          saved = applyBotUpdates(saved, edit(saved))
          return saved
        }
      }
    }
  } as unknown as RpcContext
  return { ctx, saved: () => saved }
}

const bound = (): Bot =>
  makeTestBot({
    id: 'bot-scout',
    name: 'Scout',
    larkApps: [
      { appId: APP_A, region: 'lark' },
      { appId: APP_B, region: 'lark' }
    ]
  })

describe('choosing a bot’s preferred Feishu/Lark app through bots.update', () => {
  it('saves an app the bot is bound to, and replaces it', async () => {
    const { ctx, saved } = ownerContext(bound())
    await updateBot({ botId: 'bot-scout', updates: { preferredLarkAppId: APP_B } }, ctx)
    expect(saved().preferredLarkAppId).toBe(APP_B)
    await updateBot({ botId: 'bot-scout', updates: { preferredLarkAppId: APP_A } }, ctx)
    expect(saved().preferredLarkAppId).toBe(APP_A)
  })

  it('rejects an app the bot is not bound to, keeping the earlier choice', async () => {
    const { ctx, saved } = ownerContext(bound())
    await updateBot({ botId: 'bot-scout', updates: { preferredLarkAppId: APP_A } }, ctx)
    await expect(
      updateBot(
        { botId: 'bot-scout', updates: { preferredLarkAppId: 'cli_cccccccccccccccc' } },
        ctx
      )
    ).rejects.toThrow(/connected to this bot/)
    expect(saved().preferredLarkAppId).toBe(APP_A)
  })

  it('clears the choice with null, so the bot goes back to no preference', async () => {
    const { ctx, saved } = ownerContext(bound())
    await updateBot({ botId: 'bot-scout', updates: { preferredLarkAppId: APP_B } }, ctx)
    await updateBot({ botId: 'bot-scout', updates: { preferredLarkAppId: null } }, ctx)
    expect(saved().preferredLarkAppId).toBeUndefined()
  })

  it('refuses a teammate’s copy, which can read the connectors but not rebind them', async () => {
    const { ctx, saved } = ownerContext(bound())
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: botShareScopeOf reads only callerScope.kind.
    const teammate = { ...ctx, callerScope: { kind: 'bot-share' } } as unknown as RpcContext
    await expect(
      updateBot({ botId: 'bot-scout', updates: { preferredLarkAppId: APP_B } }, teammate)
    ).rejects.toThrow(/Only the owner can change connector bindings/)
    expect(saved().preferredLarkAppId).toBeUndefined()
  })
})
