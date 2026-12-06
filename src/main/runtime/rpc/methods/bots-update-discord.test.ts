// A Discord server's roles and channels decide who may ask the bot and where it answers, so an
// agent's CLI may not change them; the owner's Orca and phone may.
import { expect, it, vi } from 'vitest'
import type { BotUpdateParams } from '../../../../shared/rpc-contract/bots-params'
import type { RpcCallerIdentity } from '../callers/rpc-caller-identity'
import type { RpcContext } from '../core'
import { updateBot } from './bots-update'

const params: BotUpdateParams = {
  botId: 'bot-1',
  updates: {
    discordGuildLimits: {
      guildId: 'guild-a',
      roles: { add: [{ id: 'role-eng', name: 'Engineers' }] }
    }
  }
}

function contextFor(caller: RpcCallerIdentity) {
  const update = vi.fn(async () => ({ id: 'bot-1' }))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a Discord limits update only reads the bot list, saves through runtime.bots.update and reads the caller.
  const context = {
    caller,
    runtime: { bots: { list: () => [], update } }
  } as unknown as RpcContext
  return { context, update }
}

it('refuses Discord roles and channels from an agent’s CLI, saving nothing', async () => {
  const agents: RpcCallerIdentity[] = [
    { kind: 'local-cli' },
    { kind: 'paired-device', deviceId: 'desktop-1', agent: true }
  ]
  for (const caller of agents) {
    const { context, update } = contextFor(caller)
    await expect(updateBot(params, context)).rejects.toThrow(
      'Only your owner changes your Discord roles and channels, in Orca.'
    )
    expect(update).not.toHaveBeenCalled()
  }
})

it('saves the owner’s Discord roles and channels', async () => {
  const people: RpcCallerIdentity[] = [
    { kind: 'desktop' },
    { kind: 'paired-device', deviceId: 'phone-1' }
  ]
  for (const caller of people) {
    const { context, update } = contextFor(caller)
    await expect(updateBot(params, context)).resolves.toEqual({
      bot: { id: 'bot-1' }
    })
    expect(update).toHaveBeenCalledWith('bot-1', params.updates)
  }
})
