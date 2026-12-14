import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { installFakeAppEnvironment } from '../../../../../config/scripts/test-runtime/environment/vitest-host-ports-setup'
import { makeTestBot } from '../../../../shared/bots/bot.test-fixture'
import { Store } from '../../../persistence/loading-store/store'
import {
  closeTestStores,
  createSqliteTestStore
} from '../../../persistence/persistence-test-harness'
import { OrcaRuntimeService } from '../../orca-runtime'
import { DESKTOP_RPC_CALLER } from '../callers/rpc-caller-identity'
import type { RpcContext } from '../core'
import { BOT_CREATE_METHOD } from './bots-create'
import { updateBot } from './bots-update'

const directory = vi.hoisted(() => vi.fn<() => Promise<{ agents: { id: string }[] }>>())
vi.mock('../../../openclaw/openclaw-session-context', async (original) => ({
  ...(await original<object>()),
  readOpenClawAgents: directory
}))
vi.mock('../../agent-session/launch/structured-agent-launch-support', async (original) => ({
  ...(await original<object>()),
  resolveHostStructuredAgentLaunchEnvironment: async () => ({ PATH: '' })
}))
vi.mock(
  '../../../native-chat/agent-launch/structured-agent-command-resolution',
  async (original) => ({
    ...(await original<object>()),
    resolveStructuredAgentCommandAsync: async () => ({ command: 'openclaw', prefixArgs: [] })
  })
)
vi.mock('../../../bots/bot-own-skills', async (original) => ({
  ...(await original<object>()),
  linkBotOwnSkills: async () => {}
}))

let root: string
function host() {
  root = mkdtempSync(join(tmpdir(), 'orca-gateway-binding-'))
  installFakeAppEnvironment({ getPath: () => root })
  directory.mockReset().mockResolvedValue({ agents: [{ id: 'main' }, { id: 'other' }] })
  const dataFile = join(root, 'orca-data.json')
  const store = createSqliteTestStore(Store, { dataFile })
  const runtime = new OrcaRuntimeService(store)
  const owner: RpcContext = { runtime, caller: DESKTOP_RPC_CALLER }
  const botId = 'bot-1'
  const teammate: RpcContext = {
    ...owner,
    callerScope: { kind: 'bot-share', botId, accountId: 'other' }
  }
  return {
    store,
    owner,
    teammate,
    botId,
    saved: async () => {
      await store.flushPendingOrThrowAsync()
      return createSqliteTestStore(Store, { dataFile }).getBots()[0]
    }
  }
}
afterEach(async () => {
  await closeTestStores()
  rmSync(root, { recursive: true, force: true })
})

it('rejects vanished Gateway agents before creating a bot', async () => {
  const { owner, store } = host()
  await expect(
    BOT_CREATE_METHOD.handler(
      { name: 'Reviewer', agent: 'openclaw', gatewayAgent: 'missing', takingOver: true },
      owner
    )
  ).rejects.toThrow('available OpenClaw agent')
  expect(store.getBots()).toEqual([])
})

it('keeps the previous provider until a live target can be saved with it', async () => {
  const { store, botId, owner, saved } = host()
  store.saveBot(makeTestBot())
  const switchTo = (gatewayAgent?: string) =>
    updateBot({ botId, updates: { agent: 'openclaw', gatewayAgent } }, owner)
  await expect(switchTo()).rejects.toThrow('available OpenClaw agent')
  await expect(switchTo('missing')).rejects.toThrow('available OpenClaw agent')
  directory.mockRejectedValueOnce(new Error('offline'))
  await expect(switchTo('main')).rejects.toThrow('offline')
  expect(store.getBots()[0].agent).toBe('codex')
  await switchTo('main')
  expect(await saved()).toMatchObject({ agent: 'openclaw', gatewayAgent: 'main' })
})

it('only the owner can bind once, switch away and reactivate the retained identity', async () => {
  const { store, botId, owner, teammate, saved } = host()
  store.saveBot(makeTestBot({ agent: 'openclaw' }))
  const bind = (gatewayAgent: string, context: RpcContext) =>
    updateBot({ botId, updates: { gatewayAgent } }, context)
  await expect(bind('other', teammate)).rejects.toThrow('Only the owner')
  await bind('main', owner)
  await expect(bind('other', owner)).rejects.toThrow('separate bot')
  const change = (agent: 'codex' | 'openclaw', context: RpcContext) =>
    updateBot({ botId, updates: { agent } }, context)
  await expect(change('codex', teammate)).rejects.toThrow('Only the owner')
  expect(await saved()).toMatchObject({ agent: 'openclaw', gatewayAgent: 'main' })
  await change('codex', owner)
  await expect(change('openclaw', teammate)).rejects.toThrow('Only the owner')
  directory.mockResolvedValueOnce({ agents: [{ id: 'other' }] })
  await expect(change('openclaw', owner)).rejects.toThrow('available OpenClaw agent')
  expect(await saved()).toMatchObject({ agent: 'codex', gatewayAgent: 'main' })
  await change('openclaw', owner)
  expect(await saved()).toMatchObject({ agent: 'openclaw', gatewayAgent: 'main' })
})

it('serializes competing first bindings against the saved identity', async () => {
  const { store, botId, owner, saved } = host()
  store.saveBot(makeTestBot({ agent: 'openclaw' }))
  const results = await Promise.allSettled(
    ['main', 'other'].map((gatewayAgent) => updateBot({ botId, updates: { gatewayAgent } }, owner))
  )
  const winners = results.filter((result) => result.status === 'fulfilled')
  expect(winners).toHaveLength(1)
  expect((await saved())?.gatewayAgent).toBe(winners[0].value.bot.gatewayAgent)
})
