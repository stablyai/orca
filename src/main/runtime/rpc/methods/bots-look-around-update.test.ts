import { describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../../../shared/bot-types'
import type { BotLookAround } from '../../../../shared/bots/bot-look-around'
import { applyBotUpdates, BotUpdate } from '../../../../shared/rpc-contract/bots-params'
import { BotLookAroundSet } from '../../../../shared/rpc-contract/bots-look-around-params'
import type { RpcContext } from '../core'
import { setLookAround as setLookAroundOnHost } from './bots-look-around'
import { updateBot } from './bots-update'

const { revokeHostMcp } = vi.hoisted(() => ({ revokeHostMcp: vi.fn(async () => {}) }))
vi.mock('../../../bots/tool-relay/bot-tool-relay', async (original) => ({
  ...(await original<object>()),
  botToolRelay: { revokeHostMcp }
}))
vi.mock('../../../bots/bot-tools-revision', async (original) => ({
  ...(await original<object>()),
  advanceBotToolsEpoch: () => {}
}))
vi.mock('../../../bots/bot-home', async (original) => ({
  ...(await original<object>()),
  botHomeFolder: () => '/home/bot-a'
}))
vi.mock('../../../bots/bot-skill-projects', async (original) => ({
  ...(await original<object>()),
  relinkBotSkills: async () => {}
}))
vi.mock('../../../bots/bot-project-runtime-env', async (original) => ({
  ...(await original<object>()),
  getBotProjectDisabledSkills: () => [],
  mergeBotEffectiveSkillRepoIds: () => []
}))

function botWith(lookAround: BotLookAround): Bot {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these methods read only agent and lookAround.
  return { id: 'bot-a', agent: 'claude', members: [], lookAround } as unknown as Bot
}

/** A host holding one bot, applying updates as its store does, inside the same callback. */
function hostWith(lookAround: BotLookAround) {
  const held = { bot: botWith(lookAround) }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the members these methods read.
  const context = {
    runtime: {
      bots: {
        assertEnabled: () => {},
        list: () => [held.bot],
        update: async (
          _id: string,
          edit: (current: Bot) => Parameters<typeof applyBotUpdates>[1]
        ) => {
          held.bot = applyBotUpdates(held.bot, edit(held.bot))
          return held.bot
        }
      },
      lookAround: { botOfLook: () => null },
      listRepos: () => [],
      listProjects: () => [],
      listVisibleProjectHostSetups: () => [],
      notifyMcpServersChanged: () => {}
    }
  } as unknown as RpcContext
  return { held, context }
}

const hours = { on: true, intervalMinutes: 60, from: '09:00', to: '17:00' }
const custom: BotLookAround = {
  on: true,
  every: 'every-2h',
  weekdaysOnly: true,
  focus: '',
  custom: hours,
  timeZone: 'Asia/Shanghai'
}

async function setLookAround(host: ReturnType<typeof hostWith>, params: object) {
  await setLookAroundOnHost(BotLookAroundSet.parse({ botId: 'bot-a', ...params }), host.context)
}

async function updateLookAround(
  host: ReturnType<typeof hostWith>,
  lookAround: object,
  more: object = {}
) {
  const params = BotUpdate.parse({ botId: 'bot-a', updates: { lookAround, ...more } })
  await updateBot(params, host.context)
}

describe('bots.lookAround.set', () => {
  it('leaves the saved hours alone for an edit that names no schedule', async () => {
    // Hours the host holds but cannot run: only an edit of the schedule may touch them.
    const host = hostWith({ ...custom, custom: { ...hours, intervalMinutes: 5 } })
    await setLookAround(host, { focus: 'PRs' })
    expect(host.held.bot.lookAround).toMatchObject({
      focus: 'PRs',
      custom: { intervalMinutes: 5 }
    })
  })

  it('fills the defaults for --every custom with none saved', async () => {
    const host = hostWith({ ...custom, custom: undefined })
    await setLookAround(host, { every: 'custom' })
    expect(host.held.bot.lookAround?.custom).toEqual({
      on: true,
      intervalMinutes: 60,
      from: '09:00',
      to: '18:00'
    })
  })
})

describe('bots.update lookAround.custom', () => {
  it('writes only the named part over what the host has saved now', async () => {
    // The caller last saw 18:00; another client has since saved 17:00.
    const host = hostWith(custom)
    await updateLookAround(host, { custom: { from: '10:00' } })
    expect(host.held.bot.lookAround?.custom).toEqual({ ...hours, from: '10:00' })
  })

  it('refuses a part that makes the merged window invalid, and saves nothing', async () => {
    const host = hostWith(custom)
    await expect(updateLookAround(host, { custom: { from: '17:30' } })).rejects.toThrow(
      'end time must be after'
    )
    await expect(updateLookAround(host, { custom: { intervalMinutes: 5 } })).rejects.toThrow(
      '30 to 720'
    )
    expect(host.held.bot.lookAround).toEqual(custom)
  })

  it('refuses a part while the hours are off, and turns Custom on from the defaults', async () => {
    const off = hostWith({ ...custom, custom: { ...hours, on: false } })
    await expect(updateLookAround(off, { custom: { to: '11:00' } })).rejects.toThrow('not on')
    await updateLookAround(off, { custom: { on: true } })
    expect(off.held.bot.lookAround?.custom).toEqual(hours)
    const none = hostWith({ ...custom, custom: undefined })
    await updateLookAround(none, { custom: { on: true } })
    expect(none.held.bot.lookAround?.custom).toEqual({ ...hours, to: '18:00' })
  })

  it('still drops the old project’s host MCP reach when the same update changes the project', async () => {
    revokeHostMcp.mockClear()
    const host = hostWith(custom)
    await updateLookAround(host, { custom: { from: '10:00' } }, { projectId: 'project-b' })
    expect(host.held.bot.projectId).toBe('project-b')
    expect(host.held.bot.lookAround?.custom).toEqual({ ...hours, from: '10:00' })
    expect(revokeHostMcp).toHaveBeenCalledTimes(1)
  })
})
