import { describe, expect, it } from 'vitest'
import type { Bot } from '../../../../shared/bot-types'
import { applyBotUpdates } from '../../../../shared/rpc-contract/bots-params'
import { makeTestBot } from '../../../../shared/bots/bot.test-fixture'
import type { BotEdit } from '../../../bots/bot-controller-store'
import type { RpcContext } from '../core'
import { BOT_GITHUB_METHODS } from './bots-github'
import { updateBot } from './bots-update'

/** A host with one bot whose edits apply as the controller applies them, and no Orca Cloud. */
function host(caller: Pick<RpcContext, 'caller' | 'callerScope'>) {
  let bot: Bot = makeTestBot({ github: { repos: [{ fullName: 'acme/web' }] } })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these methods read only these runtime members.
  const context = {
    ...caller,
    runtime: {
      bots: {
        list: () => [bot],
        update: async (_id: string, edit: BotEdit) => {
          const updates = typeof edit === 'function' ? edit(bot) : edit
          bot = updates ? applyBotUpdates(bot, updates) : bot
          return bot
        }
      },
      getConnectorCloud: () => null
    }
  } as unknown as RpcContext
  return { context, repos: () => bot.github?.repos?.map((repo) => repo.fullName) ?? null }
}

const setRepos = BOT_GITHUB_METHODS.find((method) => method.name === 'bots.github.setRepos')!
const OWNER = { caller: { kind: 'desktop' } } as Pick<RpcContext, 'caller' | 'callerScope'>
const TEAMMATE = {
  caller: { kind: 'desktop' },
  callerScope: { kind: 'bot-share', botId: 'bot-1', accountId: 'acct-2', workspaceTier: true }
} as Pick<RpcContext, 'caller' | 'callerScope'>

describe("a bot's chosen GitHub repositories", () => {
  it('can be widened by no one but its owner: not by a teammate, not through a GitHub reconnect', async () => {
    const shared = host(TEAMMATE)
    await expect(
      updateBot({ botId: 'bot-1', updates: { github: null } }, shared.context)
    ).rejects.toThrow()
    await expect(
      setRepos.handler({ botId: 'bot-1', repos: null }, shared.context)
    ).rejects.toThrow()
    await expect(
      setRepos.handler({ botId: 'bot-1', repos: ['acme/api'], add: true }, shared.context)
    ).rejects.toThrow()
    expect(shared.repos()).toEqual(['acme/web'])

    const owner = host(OWNER)
    await setRepos.handler({ botId: 'bot-1', repos: null }, owner.context)
    expect(owner.repos()).toBeNull()
  })

  it("adds an offer's repositories to the ones chosen, and never narrows a bot that hears every one", async () => {
    const owner = host(OWNER)
    await setRepos.handler(
      { botId: 'bot-1', repos: ['acme/api', 'ACME/web'], add: true },
      owner.context
    )
    expect(owner.repos()).toEqual(['acme/web', 'acme/api'])
    await setRepos.handler({ botId: 'bot-1', repos: null }, owner.context)
    await setRepos.handler({ botId: 'bot-1', repos: ['acme/docs'], add: true }, owner.context)
    expect(owner.repos()).toBeNull()
  })
})
