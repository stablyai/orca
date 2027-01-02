import { expect, it } from 'vitest'
import type { Bot } from '#shared/bot-types'
import { applyBotUpdates, type BotHostUpdates } from '#shared/rpc-contract/bots-params'
import { BOT_WORK_CHOICE_DEFAULTS } from '#shared/bots/settings/bot-work-choices'
import { makeTestBot } from '../../../bots/core/bot.test-fixture'
import { SCOPE } from '../../../bots/team-share/teammate-tabs.test-support'
import { LOCAL_CLI_RPC_CALLER } from '../callers/rpc-caller-identity'
import type { RpcContext } from '../core'
import { updateBot } from './bots-update'

it('lets the owner’s CLI set a bot’s fallback mode and refuses a teammate', async () => {
  let saved: Bot = makeTestBot({ id: 'bot-1', agent: 'claude' })
  const runtime = {
    parts: {
      bots: {
        records: {
          update: async (_id: string, edit: (current: Bot) => BotHostUpdates | null) => {
            const updates = edit(saved)
            saved = updates ? applyBotUpdates(saved, updates) : saved
            return saved
          },
          workChoices: () => BOT_WORK_CHOICE_DEFAULTS
        }
      }
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow RpcContext subset exercised by a fallback-only update.
  const owner = { runtime, caller: LOCAL_CLI_RPC_CALLER } as unknown as RpcContext
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: as above, seen from a teammate's Orca.
  const teammate = { runtime, callerScope: SCOPE } as unknown as RpcContext

  await updateBot(
    { botId: 'bot-1', updates: { fallbackMode: 'own', fallbackAgents: ['codex'] } },
    owner
  )
  expect([saved.fallbackMode, saved.fallbackAgents]).toEqual(['own', ['codex']])
  await expect(
    updateBot({ botId: 'bot-1', updates: { fallbackMode: 'off' } }, teammate)
  ).rejects.toThrow('Only the owner changes fallback agents.')
  await expect(
    updateBot(
      { botId: 'bot-1', updates: { fallbackEntries: [{ agent: 'claude', model: 'opus' }] } },
      teammate
    )
  ).rejects.toThrow('Only the owner changes fallback agents.')
  expect([saved.fallbackMode, saved.fallbackAgents]).toEqual(['own', ['codex']])
})
