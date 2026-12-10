import { describe, expect, it } from 'vitest'
import type { Bot } from '../../../../shared/bot-types'
import { applyBotUpdates } from '../../../../shared/rpc-contract/bots-params'
import { makeTestBot } from '../../../../shared/bots/bot.test-fixture'
import type { BotEdit } from '../../../bots/bot-controller-store'
import type { RpcContext } from '../core'
import { BOT_GITHUB_METHODS } from './bots-github'
import { updateBot } from './bots-update'

/** A host with one bot whose edits apply as the controller applies them, and no Orca Cloud.
 *  `listed`: what a read outside the update queue sees, e.g. from before the owner chose. */
function host(caller: Pick<RpcContext, 'caller' | 'callerScope'>, listed?: Bot) {
  let bot: Bot = makeTestBot({ github: { repos: [{ fullName: 'acme/web' }] } })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these methods read only these runtime members.
  const context = {
    ...caller,
    runtime: {
      bots: {
        list: () => [listed ?? bot],
        update: async (_id: string, edit: BotEdit) => {
          const updates = typeof edit === 'function' ? edit(bot) : edit
          bot = updates ? applyBotUpdates(bot, updates) : bot
          return bot
        }
      },
      getConnectorCloud: () => null
    }
  } as unknown as RpcContext
  return {
    context,
    repos: () => bot.github?.repos?.map((repo) => repo.fullName) ?? null,
    removedOrgs: () => bot.github?.removedInstallationIds
  }
}

const setRepos = BOT_GITHUB_METHODS.find((method) => method.name === 'bots.github.setRepos')!
const OWNER: Pick<RpcContext, 'caller' | 'callerScope'> = { caller: { kind: 'desktop' } }
const TEAMMATE: Pick<RpcContext, 'caller' | 'callerScope'> = {
  caller: { kind: 'desktop' },
  callerScope: { kind: 'bot-share', botId: 'bot-1', accountId: 'acct-2', workspaceTier: true }
}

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
    // Decided on the bot as saved when the write runs, not on an earlier read.
    const raced = host(TEAMMATE, makeTestBot({ github: {} }))
    await expect(
      updateBot({ botId: 'bot-1', updates: { github: null } }, raced.context)
    ).rejects.toThrow()
    expect(raced.repos()).toEqual(['acme/web'])

    const owner = host(OWNER)
    await setRepos.handler({ botId: 'bot-1', repos: null }, owner.context)
    expect(owner.repos()).toBeNull()
  })

  it('lets a teammate change its GitHub orgs, which keeps the choice, but only its owner take GitHub off', async () => {
    const shared = host(TEAMMATE)
    await updateBot(
      { botId: 'bot-1', updates: { github: { removedInstallationIds: ['7'] } } },
      shared.context
    )
    expect(shared.removedOrgs()).toEqual(['7'])
    expect(shared.repos()).toEqual(['acme/web'])
    await expect(
      updateBot({ botId: 'bot-1', updates: { github: null } }, shared.context)
    ).rejects.toThrow()
    expect(shared.repos()).toEqual(['acme/web'])

    const owner = host(OWNER)
    await updateBot(
      { botId: 'bot-1', updates: { github: { removedInstallationIds: ['7'] } } },
      owner.context
    )
    expect(owner.removedOrgs()).toEqual(['7'])
    expect(owner.repos()).toEqual(['acme/web'])
    await updateBot({ botId: 'bot-1', updates: { github: null } }, owner.context)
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
    // A card drawn while the bot was limited never writes over a choice that changed since.
    await expect(
      setRepos.handler(
        { botId: 'bot-1', repos: ['acme/docs'], add: true, ifCurrently: 'limited' },
        owner.context
      )
    ).rejects.toThrow()
    expect(owner.repos()).toBeNull()
  })
})
