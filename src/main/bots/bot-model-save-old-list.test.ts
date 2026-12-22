import { expect, it, vi } from 'vitest'
import {
  harness,
  listing
} from '../native-chat/agent-model-catalog/agent-model-catalog-account-list-test-support'
import { AgentModelCatalogStore } from '../native-chat/agent-model-catalog/agent-model-catalog-store'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { prepareBotAgentSetupUpdate } from './bot-agent-setup-validation'
import { makeTestBot } from './bot.test-fixture'

vi.mock('./bot-home', () => ({ botHomeFolder: () => '/bot' }))

it.each([
  { pick: 'model-b', stamp: 'same', saves: 'at once' },
  { pick: 'model-c', stamp: 'same', saves: 'after the new list' },
  { pick: 'model-b', stamp: 'changed', saves: 'after the new list' }
])('saves $pick $saves from a day-old list with $stamp inputs', async ({ pick, stamp, saves }) => {
  let now = 1_000_000
  let inputStamp = 'same'
  const run = vi.fn(async () => listing(['model-a', 'model-b']))
  const resolve = async (_home: unknown, cwd: string) => ({
    identity: { command: 'claude', cwd },
    inputStamp,
    run
  })
  const { service } = harness('claude', {
    store: new AgentModelCatalogStore({ now: () => now }),
    probes: { claude: Object.assign(run, { resolve }) }
  })
  await service.read({ agent: 'claude', workspacePath: '/bot', waitForListing: true })
  now += 24 * 60 * 60_000
  inputStamp = stamp
  const relist = Promise.withResolvers<ReturnType<typeof listing>>()
  run.mockImplementation(() => relist.promise)

  const bot = makeTestBot({ id: 'bot', agent: 'claude', launch: { model: 'model-a' } })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a model save reads only these members.
  const runtime = {
    bots: { list: () => [bot] },
    requireStore: () => ({ getSettings: () => ({}) }),
    structuredAgentModelCatalog: async () => service
  } as unknown as OrcaRuntimeService
  let saved = false
  const save = prepareBotAgentSetupUpdate(runtime, 'bot', { launch: { model: pick } }).then(
    (update) => {
      saved = true
      return update.resolve(bot)
    }
  )
  await vi.waitFor(() => expect(run).toHaveBeenCalledTimes(2))
  // The listing is held, so everything that can finish without it has after these turns.
  for (let turn = 0; turn < 20; turn += 1) {
    await new Promise((resolve) => setImmediate(resolve))
  }
  const savedWhileListing = saved
  relist.resolve(listing(['model-a', 'model-b', 'model-c']))
  expect(await save).toMatchObject({ launch: { model: pick } })
  expect(savedWhileListing).toBe(saves === 'at once')
})
