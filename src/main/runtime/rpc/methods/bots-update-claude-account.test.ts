import { describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../../../shared/bot-types'
import { LOCAL_CLI_RPC_CALLER } from '../callers/rpc-caller-identity'
import type { RpcContext } from '../core'
import { updateBot } from './bots-update'

const WORK = { id: 'work', email: 'work@example.com', managedAuthRuntime: 'host' }

function contextFor(extra: Partial<RpcContext>) {
  const saved: Partial<Bot>[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: updateBot reads only id and name for a claudeAccountId-only update.
  const bot = { id: 'bot-1', name: 'ranger' } as Bot
  const update = vi.fn(async (_id: string, edit: (current: Bot) => Partial<Bot>) => {
    const next = { ...bot, ...edit(bot) }
    saved.push(next)
    return next
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a claudeAccountId-only update reaches only requireStore, bots.update and the caller fields.
  const context = {
    runtime: {
      requireStore: () => ({ getSettings: () => ({ claudeManagedAccounts: [WORK] }) }),
      bots: { update }
    },
    ...extra
  } as unknown as RpcContext
  return { context, saved, update }
}

describe('bots.update claudeAccountId', () => {
  it('lets the local orca CLI set and clear the pin', async () => {
    const { context, saved } = contextFor({ caller: LOCAL_CLI_RPC_CALLER })
    await updateBot({ botId: 'bot-1', updates: { claudeAccountId: 'work' } }, context)
    await updateBot({ botId: 'bot-1', updates: { claudeAccountId: null } }, context)
    expect(saved.map((bot) => bot.claudeAccountId)).toEqual(['work', null])
  })

  it('refuses a teammate the bot is shared with, before saving, even to clear it', async () => {
    const { context, update } = contextFor({
      callerScope: { kind: 'bot-share', botId: 'bot-1', accountId: 'teammate' }
    })
    for (const claudeAccountId of ['work', null]) {
      await expect(
        updateBot({ botId: 'bot-1', updates: { claudeAccountId } }, context)
      ).rejects.toThrow("Only the bot's owner changes which Claude account it runs on.")
    }
    expect(update).not.toHaveBeenCalled()
  })
})
