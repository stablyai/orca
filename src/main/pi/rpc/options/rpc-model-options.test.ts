import { expect, it } from 'vitest'
import { agentModelCatalogEntry } from '../../../native-chat/agent-model-catalog/agent-model-catalog-entry'
import { AgentModelCatalogInternPool } from '../../../native-chat/agent-model-catalog/agent-model-catalog-intern'
import {
  catalogRow,
  parseCatalogEntry
} from '../../../native-chat/agent-model-catalog/agent-model-catalog-row-codec'
import { readPiRpcModelOptions } from './rpc-model-options'

const SHARED_NAME = 'DeepSeek-V4.1-Flash'

/** Two providers whose configured models share one display name. */
const sameNamedModels = [
  { id: 'deepseek-v4.1-flash-1017', provider: 'DeepSeek 账号', name: SHARED_NAME },
  { id: 'deepseek-v4.1-flash-1017', provider: 'bailian', name: SHARED_NAME }
]

const rpc = {
  request: async () => ({
    models: sameNamedModels.map((model) => ({ ...model, reasoning: false }))
  })
}

it('names the provider of every Pi model, so same-named models stay distinguishable', async () => {
  const options = await readPiRpcModelOptions(rpc)
  expect(options.map(({ id, label, group }) => ({ id, label, group }))).toEqual([
    { id: 'DeepSeek 账号/deepseek-v4.1-flash-1017', label: SHARED_NAME, group: 'DeepSeek 账号' },
    { id: 'bailian/deepseek-v4.1-flash-1017', label: SHARED_NAME, group: 'bailian' }
  ])
})

it('keeps a Pi model’s provider through the persisted catalog row', async () => {
  const entry = agentModelCatalogEntry(
    'pi',
    'fingerprint',
    { models: await readPiRpcModelOptions(rpc), origin: 'probe', at: 1 },
    null,
    null
  )
  if (!entry) {
    throw new Error('Pi catalog entry expected')
  }
  const parsed = parseCatalogEntry(
    JSON.parse(catalogRow(entry).json),
    new AgentModelCatalogInternPool()
  )
  expect(parsed?.models.map(({ id, group }) => ({ id, group }))).toEqual([
    { id: 'DeepSeek 账号/deepseek-v4.1-flash-1017', group: 'DeepSeek 账号' },
    { id: 'bailian/deepseek-v4.1-flash-1017', group: 'bailian' }
  ])
})
