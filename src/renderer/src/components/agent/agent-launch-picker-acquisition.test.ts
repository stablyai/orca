import { expect, it } from 'vitest'
import {
  demandAgentPickerModelEfforts,
  observeAgentPickerAcquisition,
  retryAgentPickerCatalog
} from './agent-launch-picker-acquisition'
import { agentLaunchSetupState } from './agent-launch-setup-state'
import {
  agentPickerDraft,
  type AgentPickerEntry
} from '../../../../shared/agent-launch/picker/agent-launch-picker'

const ENTRY: AgentPickerEntry = {
  agent: 'antigravity',
  label: 'Antigravity',
  rows: [],
  surfaces: ['chat'],
  defaultSurface: 'chat',
  terminal: { options: {} },
  structured: { options: {} },
  catalog: { origin: 'unknown' }
}
const catalog = (id: string): AgentPickerEntry['catalog'] => ({
  origin: 'probe',
  fetchedAt: 0,
  models: [{ id, label: id, isDefault: false, efforts: [] }]
})
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

it('a Refresh of a settled catalog shows what the listing it started found', async () => {
  // As the host answers: a read that doesn't wait gets the saved catalog while the relist runs.
  let listed = catalog('before-refresh')
  let shown: AgentPickerEntry[] = []
  const stop = observeAgentPickerAcquisition(
    'refresh-settled',
    [ENTRY],
    {
      catalog: async (_entry, waitForListing, _signal, relist = false) => {
        const saved = listed
        if (relist) {
          listed = catalog('after-refresh')
        }
        return waitForListing ? listed : saved
      },
      support: async () => undefined
    },
    { publish: (entries) => (shown = entries), selected: () => 'antigravity' }
  )
  await settle()
  expect(shown[0].catalogRead).toBe('settled')
  retryAgentPickerCatalog('refresh-settled', 'antigravity', true)
  await settle()
  expect(shown[0].catalog.origin !== 'unknown' && shown[0].catalog.models[0].id).toBe(
    'after-refresh'
  )
  expect(shown[0].catalogRead).toBe('settled')
  stop()
})

it('demands efforts on selection sequentially without losing queued models', async () => {
  const entry: AgentPickerEntry = { ...ENTRY, agent: 'opencode2', label: 'OpenCode 2' }
  const row = (id: string, unknown = true) => ({
    id,
    label: id,
    isDefault: false,
    efforts: unknown ? [] : [{ value: 'high', label: 'High' }],
    ...(unknown ? { effortsKnown: false as const } : {})
  })
  const initial: AgentPickerEntry['catalog'] = {
    origin: 'probe',
    fetchedAt: 0,
    models: [row('a', false), row('b'), row('c')]
  }
  const demanded: (string | undefined)[] = []
  let shown: AgentPickerEntry[] = []
  const known = new Set<string>(['a'])
  const stop = observeAgentPickerAcquisition(
    'demand-model-efforts',
    [entry],
    {
      canDiscoverEfforts: true,
      catalog: async (_e, wait, _s, _r, model) => {
        demanded.push(model)
        if (!model || !wait) {
          return model ? { ...initial, listingInProgress: true } : initial
        }
        known.add(model)
        return {
          origin: 'probe',
          fetchedAt: known.size,
          models: ['a', 'b', 'c'].map((id) => row(id, !known.has(id)))
        }
      },
      support: async () => undefined
    },
    { publish: (entries) => (shown = entries), selected: () => 'opencode2' }
  )
  await settle()
  for (const id of ['b', 'c', 'b']) {
    demandAgentPickerModelEfforts('demand-model-efforts', 'opencode2', id)
  }
  for (let i = 0; i < 6; i++) {
    await settle()
  }
  expect(demanded).toEqual([undefined, 'b', 'b', 'c', 'c'])
  const models = shown[0].catalog.origin !== 'unknown' ? shown[0].catalog.models : []
  expect(models.map((m) => m.efforts[0]?.value)).toEqual(['high', 'high', 'high'])
  stop()
})

it('unlocks Pi model and effort selection once empty launch support settles without injecting defaults', async () => {
  const piCatalog = catalog('anthropic/claude-sonnet-4-5')
  const piEntry: AgentPickerEntry = {
    ...ENTRY,
    agent: 'pi',
    label: 'Pi',
    structuredDefaultsPending: true,
    catalog: piCatalog,
    catalogRead: 'settled'
  }
  let resolveSupport: ((value: AgentPickerEntry['structured'] | undefined) => void) | undefined
  let shown: AgentPickerEntry[] = []
  const stop = observeAgentPickerAcquisition(
    'pi-empty-support-settled',
    [piEntry],
    {
      catalog: async () => piCatalog,
      support: () =>
        new Promise<AgentPickerEntry['structured'] | undefined>((resolve) => {
          resolveSupport = resolve
        })
    },
    { publish: (entries) => (shown = entries), selected: () => 'pi' }
  )

  expect(shown[0].structuredDefaultsPending).toBe(true)
  const pendingState = agentLaunchSetupState(shown[0], agentPickerDraft(shown[0], 'chat'))
  expect(pendingState.modelDisabled).toBe(true)
  expect(pendingState.optionRows.find((row) => row.id === 'effort')?.settable).toBe(false)

  resolveSupport?.({ options: {} })
  await settle()

  expect(shown[0].structuredDefaultsPending).toBe(false)
  const settledState = agentLaunchSetupState(shown[0], agentPickerDraft(shown[0], 'chat'))
  expect(settledState.modelDisabled).toBe(false)
  expect(settledState.currentModel).toBeUndefined()
  expect(settledState.optionRows.find((row) => row.id === 'effort')?.settable).toBe(true)
  stop()
})
