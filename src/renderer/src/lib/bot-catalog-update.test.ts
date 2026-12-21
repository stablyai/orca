import { expect, it, vi } from 'vitest'
import type { Bot } from '../../../shared/bot-types'
import { applyBotUpdates, type BotUpdateParams } from '../../../shared/rpc-contract/bots-params'
import { makeTestBot } from '../../../shared/bots/bot.test-fixture'
import { readHostBots, updateBot } from './bot-catalog'
import { publishBots } from './bot-catalog-snapshot'

const { rpc } = vi.hoisted(() => ({
  rpc: vi.fn<(_target: unknown, method: string, params?: BotUpdateParams) => Promise<unknown>>()
}))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: rpc }))

it('shows the saved profile before overlapping bot edits finish', async () => {
  const bot = makeTestBot({ agent: 'hermes', name: 'Bot', launch: { model: 'old-model' } })
  const readBot = () => readHostBots('local').find((entry) => entry.id === bot.id)
  const rename = Promise.withResolvers<{ bot: Bot }>()
  const profile = Promise.withResolvers<{ bot: Bot }>()
  const saved = { ...bot, hermesProfile: 'builder', launch: undefined }
  rpc.mockImplementation(async (_target, method, params) => {
    if (method === 'bots.list') {
      return { bots: [{ ...saved, name: 'Renamed' }] }
    }
    return params?.updates.name ? rename.promise : profile.promise
  })
  publishBots([bot], undefined, 'local')
  const savingName = updateBot(bot, { name: 'Renamed' })
  const savingProfile = updateBot(bot, { hermesProfile: 'builder' })
  const beforeSave = readBot()

  profile.resolve({ bot: saved })
  await savingProfile
  const afterSave = readBot()

  rename.resolve({ bot: { ...bot, name: 'Renamed' } })
  await savingName
  expect(beforeSave).toMatchObject({ name: 'Renamed' })
  expect(beforeSave?.hermesProfile).toBeUndefined()
  expect(afterSave).toMatchObject({ name: 'Renamed', hermesProfile: 'builder' })
  expect(afterSave?.launch).toBeUndefined()
  expect(readBot()).toMatchObject({ name: 'Renamed', hermesProfile: 'builder' })
})

it('orders profile edits with an agent switch that clears the profile', async () => {
  const bot = makeTestBot({ agent: 'hermes', name: 'Bot' })
  const profile = Promise.withResolvers<{ bot: Bot }>()
  const agent = Promise.withResolvers<{ bot: Bot }>()
  const agentRequested = Promise.withResolvers<void>()
  let changedAgent: Bot = bot
  rpc.mockImplementation(async (_target, method, params) => {
    if (method === 'bots.list') {
      return { bots: [changedAgent] }
    }
    if (params?.updates.agent) {
      agentRequested.resolve()
      return agent.promise
    }
    return profile.promise
  })
  publishBots([bot], undefined, 'local')
  const savingProfile = updateBot(bot, { hermesProfile: 'builder' })
  const switchingAgent = updateBot(bot, { agent: 'opencode2' })
  await Promise.resolve()
  const agentBeforeSave = readHostBots('local')[0]?.agent
  changedAgent = { ...bot, hermesProfile: 'builder' }
  profile.resolve({ bot: changedAgent })
  await savingProfile
  await agentRequested.promise
  changedAgent = { ...bot, agent: 'opencode2' }
  agent.resolve({ bot: changedAgent })
  await switchingAgent
  expect(agentBeforeSave).toBe('hermes')
  expect(readHostBots('local')[0]?.agent).toBe('opencode2')
  expect(readHostBots('local')[0]?.hermesProfile).toBeUndefined()
})

it('keeps a model picked after a profile save began while that model is still saving', async () => {
  const bot = makeTestBot({ agent: 'hermes', launch: { model: 'old-model' } })
  const profile = Promise.withResolvers<{ bot: Bot }>()
  const model = Promise.withResolvers<{ bot: Bot }>()
  const profileAtModelSave = Promise.withResolvers<string | undefined>()
  const savedProfile = { ...bot, hermesProfile: 'builder', launch: undefined }
  const savedModel = { ...savedProfile, launch: { model: 'new-model' } }
  rpc.mockImplementation(async (_target, method, params) => {
    if (method === 'bots.list') {
      return { bots: [savedModel] }
    }
    if (params?.updates.launch) {
      profileAtModelSave.resolve(readHostBots('local')[0]?.hermesProfile)
      return model.promise
    }
    return profile.promise
  })
  publishBots([bot], undefined, 'local')
  const savingProfile = updateBot(bot, { hermesProfile: 'builder' })
  const savingModel = updateBot(bot, { launch: { model: 'new-model' } })

  profile.resolve({ bot: savedProfile })
  await savingProfile
  const profileWhenModelSent = await profileAtModelSave.promise
  const whileModelSaves = readHostBots('local')[0]

  model.resolve({ bot: savedModel })
  await savingModel
  expect(whileModelSaves).toMatchObject({
    hermesProfile: 'builder',
    launch: { model: 'new-model' }
  })
  expect(profileWhenModelSent).toBe('builder')
})

it('keeps the saved new-agent launch when an old-agent pick reaches the queue', async () => {
  const bot = makeTestBot({ agent: 'hermes', launch: { model: 'original' } })
  const switchStarted = Promise.withResolvers<void>()
  const finishSwitch = Promise.withResolvers<void>()
  let persisted = bot
  rpc.mockImplementation(async (_target, method, params) => {
    if (method === 'bots.list') {
      return { bots: [persisted] }
    }
    if (!params) {
      throw new Error('Missing update parameters')
    }
    if (params.updates.agent) {
      switchStarted.resolve()
      await finishSwitch.promise
    }
    persisted = applyBotUpdates(persisted, params.updates)
    return { bot: persisted }
  })
  publishBots([bot], undefined, 'local')
  const switching = updateBot(bot, { agent: 'opencode2', launch: { model: 'new-agent-model' } })
  await switchStarted.promise
  const stale = updateBot(bot, { launch: { model: 'old-agent-model' } })
  finishSwitch.resolve()
  await Promise.all([switching, stale])
  expect(readHostBots('local')[0]).toMatchObject({
    agent: 'opencode2',
    launch: { model: 'new-agent-model' }
  })
})
