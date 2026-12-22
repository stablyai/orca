import { expect, it, onTestFinished, vi } from 'vitest'
import {
  harness,
  listing
} from '../native-chat/agent-model-catalog/agent-model-catalog-account-list-test-support'
import { AgentModelCatalogStore } from '../native-chat/agent-model-catalog/agent-model-catalog-store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { prepareBotAgentSetupUpdate } from './bot-agent-setup-validation'
import { makeTestBot } from './bot.test-fixture'

vi.mock('./bot-home', () => ({ botHomeFolder: () => '/bot' }))

const AGENTS = ['claude', 'codex'] as const

async function dayOldList(agent: (typeof AGENTS)[number]) {
  let now = 1_000_000
  const inputs = { stamp: 'same' }
  const run = vi.fn(async () => listing(['model-a', 'model-b']))
  const resolve = async (_home: unknown, cwd: string) => ({
    identity: { command: agent, cwd },
    inputStamp: inputs.stamp,
    run
  })
  const { service } = harness(agent, {
    store: new AgentModelCatalogStore({ now: () => now }),
    probes: { [agent]: Object.assign(run, { resolve }) }
  })
  await service.read({ agent, workspacePath: '/bot', waitForListing: true })
  now += 24 * 60 * 60_000
  const relist = Promise.withResolvers<ReturnType<typeof listing>>()
  run.mockImplementation(() => relist.promise)
  // Stopping the catalog waits for the listing, so a failed test must not leave it held.
  onTestFinished(() => relist.resolve(listing(['model-a'])))

  const bot = makeTestBot({ id: 'bot', agent, launch: { model: 'model-a' } })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a model save reads only these members.
  const runtime = {
    bots: { list: () => [bot] },
    requireStore: () => ({ getSettings: () => ({}) }),
    structuredAgentModelCatalog: async () => service
  } as unknown as OrcaRuntimeService
  const save = (model: string) => {
    const state = { settled: false }
    const saved = prepareBotAgentSetupUpdate(runtime, 'bot', { launch: { model } })
      .then((update) => update.resolve(bot))
      .finally(() => {
        state.settled = true
      })
    saved.catch(() => {})
    return { state, saved }
  }
  return { service, inputs, run, relist, save }
}

// The listing is held, so everything that can finish without it has after these turns.
async function settleWithoutListing(): Promise<void> {
  for (let turn = 0; turn < 20; turn += 1) {
    await new Promise((resolve) => setImmediate(resolve))
  }
}

it.each([
  { pick: 'model-b', stamp: 'same', saves: 'at once' },
  { pick: 'model-c', stamp: 'same', saves: 'after the new list' },
  { pick: 'model-b', stamp: 'changed', saves: 'after the new list' }
])('saves $pick $saves from a day-old list with $stamp inputs', async ({ pick, stamp, saves }) => {
  const { inputs, run, relist, save } = await dayOldList('claude')
  inputs.stamp = stamp
  const { state, saved } = save(pick)
  await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(2))
  await settleWithoutListing()
  const savedWhileListing = state.settled
  relist.resolve(listing(['model-a', 'model-b', 'model-c']))
  expect(await saved).toMatchObject({ launch: { model: pick } })
  expect(savedWhileListing).toBe(saves === 'at once')
})

it.each(AGENTS)('checks the %s inputs again when a new list is already running', async (agent) => {
  const { service, inputs, run, relist, save } = await dayOldList(agent)
  await service.demandAndRead({ agent, workspacePath: '/bot' })
  await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(2))

  expect(await save('model-b').saved).toMatchObject({ launch: { model: 'model-b' } })
  expect(run).toHaveBeenCalledTimes(2)

  inputs.stamp = 'changed'
  const { state, saved } = save('model-b')
  await settleWithoutListing()
  expect(state.settled).toBe(false)
  relist.resolve(listing(['model-a']))
  await expect(saved).rejects.toThrow('model-b')
})
