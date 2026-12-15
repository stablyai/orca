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

const neonCatalog = catalog('gemini-4-neon')
const listedDefault: AgentPickerEntry['catalog'] = {
  origin: 'probe',
  fetchedAt: 0,
  listingNamesConfiguredModel: true,
  models: [{ id: 'gemini-4-neon', label: 'gemini-4-neon', isDefault: true, efforts: [] }]
}
const settingsLoadedEntry: AgentPickerEntry = {
  ...ENTRY,
  defaultsPending: false,
  structuredDefaultsPending: true,
  catalog: neonCatalog,
  catalogRead: 'settled'
}
/** Launch support that rejects as an ambiguous selector once, then resolves. */
function supportFailingOnce() {
  let calls = 0
  return {
    calls: () => calls,
    support: async () => {
      calls += 1
      if (calls === 1) {
        throw new Error('selector_ambiguous')
      }
      return { model: 'gemini-4-neon', options: {} }
    }
  }
}

it('unlocks model and effort selection when launch support fails after host settings load', async () => {
  let resolveSettings: ((entries: AgentPickerEntry[]) => void) | undefined
  let resolveCatalog: ((catalog: AgentPickerEntry['catalog']) => void) | undefined
  let shown: AgentPickerEntry[] = []
  const supportRead = supportFailingOnce()
  const reads = {
    settings: () =>
      new Promise<AgentPickerEntry[]>((resolve) => {
        resolveSettings = resolve
      }),
    catalog: () =>
      new Promise<AgentPickerEntry['catalog']>((resolve) => {
        resolveCatalog = resolve
      }),
    support: supportRead.support
  }
  const stop = observeAgentPickerAcquisition(
    'support-rejected-unlocks',
    [{ ...settingsLoadedEntry, defaultsPending: true }],
    reads,
    { publish: (entries) => (shown = entries), selected: () => 'antigravity' }
  )

  // Support rejects before settings settle: stay pending until host settings arrive.
  await settle()
  expect(supportRead.calls()).toBe(1)
  expect(shown[0].structuredDefaultsPending).toBe(true)
  expect(agentLaunchSetupState(shown[0], agentPickerDraft(shown[0], 'chat')).modelDisabled).toBe(
    true
  )

  resolveSettings?.([settingsLoadedEntry])
  resolveCatalog?.(neonCatalog)
  await settle()
  expect(shown[0].structuredDefaultsPending).toBe(false)
  const unlockedState = agentLaunchSetupState(shown[0], agentPickerDraft(shown[0], 'chat'))
  expect(unlockedState.modelDisabled).toBe(false)
  expect(unlockedState.optionRows.find((row) => row.id === 'effort')?.settable).toBe(true)
  stop()
})

it('re-queues failed launch support on reopen while a catalog read keeps the acquisition alive', async () => {
  let shown: AgentPickerEntry[] = []
  const supportRead = supportFailingOnce()
  const reads = {
    catalog: () => new Promise<AgentPickerEntry['catalog']>(() => {}),
    support: supportRead.support
  }
  const observe = () =>
    observeAgentPickerAcquisition(
      'support-rejected-reopen-retained',
      [{ ...settingsLoadedEntry }],
      reads,
      { publish: (entries) => (shown = entries), selected: () => 'antigravity' }
    )

  const stopFirst = observe()
  await settle()
  expect(supportRead.calls()).toBe(1)
  expect(shown[0].structuredDefaultsPending).toBe(false)
  stopFirst()

  const stopReopen = observe()
  await settle()
  expect(supportRead.calls()).toBe(2)
  expect(shown[0].structuredDefaultsPending).toBe(false)
  expect(shown[0].structured.model).toBe('gemini-4-neon')
  stopReopen()
})

it('a failed launch support read never reports the listed default as the chat model', async () => {
  let shown: AgentPickerEntry[] = []
  const stop = observeAgentPickerAcquisition(
    'support-rejected-no-listed-default',
    [{ ...settingsLoadedEntry, catalog: listedDefault }],
    {
      catalog: async () => listedDefault,
      support: async () => {
        throw new Error('selector_ambiguous')
      }
    },
    { publish: (entries) => (shown = entries), selected: () => 'antigravity' }
  )
  await settle()
  const state = agentLaunchSetupState(shown[0], agentPickerDraft(shown[0], 'chat'))
  expect(shown[0].structuredDefaultsPending).toBe(false)
  expect(state.modelDisabled).toBe(false)
  expect(state.currentModel).toBeUndefined()
  stop()
})

it('a failed launch support read keeps the listed default once host settings already know it', async () => {
  let shown: AgentPickerEntry[] = []
  const stop = observeAgentPickerAcquisition(
    'support-rejected-structured-known',
    [{ ...settingsLoadedEntry, defaultsPending: true, catalog: listedDefault }],
    {
      settings: async () => [
        { ...settingsLoadedEntry, structuredDefaultsPending: false, catalog: listedDefault }
      ],
      catalog: async () => listedDefault,
      support: async () => {
        throw new Error('selector_ambiguous')
      }
    },
    { publish: (entries) => (shown = entries), selected: () => 'antigravity' }
  )
  await settle()
  const state = agentLaunchSetupState(shown[0], agentPickerDraft(shown[0], 'chat'))
  expect(shown[0].structuredDefaultsPending).toBe(false)
  expect(shown[0].structuredDefaultsUnread).toBeUndefined()
  expect(state.modelDisabled).toBe(false)
  expect(state.currentModel).toBe('gemini-4-neon')
  stop()
})

it('scoped invalidation requeues only matching canonical agents and leaves unrelated rows intact', async () => {
  const claudeEntry: AgentPickerEntry = {
    ...ENTRY,
    agent: 'claude',
    label: 'Claude'
  }
  const teamsEntry: AgentPickerEntry = {
    ...ENTRY,
    agent: 'claude-agent-teams',
    label: 'Claude Teams'
  }
  const codexEntry: AgentPickerEntry = {
    ...ENTRY,
    agent: 'codex',
    label: 'Codex'
  }
  const agyEntry: AgentPickerEntry = {
    ...ENTRY,
    agent: 'antigravity',
    label: 'Antigravity'
  }
  let invalidate: ((agents?: ReadonlySet<string>) => void) | undefined
  const counts = new Map<string, number>()
  let shown: AgentPickerEntry[] = []
  const stop = observeAgentPickerAcquisition(
    'scoped-invalidation',
    [claudeEntry, teamsEntry, codexEntry, agyEntry],
    {
      catalog: async (entry) => {
        const next = (counts.get(entry.agent) ?? 0) + 1
        counts.set(entry.agent, next)
        return catalog(`${entry.agent}-v${next}`)
      },
      subscribeInvalidation: (listener) => {
        invalidate = listener
        return () => {
          invalidate = undefined
        }
      },
      support: async () => undefined
    },
    { publish: (entries) => (shown = entries), selected: () => 'antigravity' }
  )
  for (let i = 0; i < 4; i++) {
    await settle()
  }
  expect(
    shown.map((e) => (e.catalog.origin !== 'unknown' ? e.catalog.models[0].id : null))
  ).toEqual(['claude-v1', 'claude-agent-teams-v1', 'codex-v1', 'antigravity-v1'])

  // Scoped antigravity invalidation refreshes only antigravity.
  invalidate?.(new Set(['antigravity']))
  expect(shown[2].catalog.origin !== 'unknown' && shown[2].catalog.models[0].id).toBe('codex-v1')
  expect(shown[3].catalogRead).toBe('pending')
  await settle()
  expect(
    shown.map((e) => (e.catalog.origin !== 'unknown' ? e.catalog.models[0].id : null))
  ).toEqual(['claude-v1', 'claude-agent-teams-v1', 'codex-v1', 'antigravity-v2'])

  // Scoped claude invalidation refreshes both claude and claude-agent-teams via canonical optionCatalogAgent.
  invalidate?.(new Set(['claude']))
  expect(shown[2].catalog.origin !== 'unknown' && shown[2].catalog.models[0].id).toBe('codex-v1')
  expect(shown[3].catalog.origin !== 'unknown' && shown[3].catalog.models[0].id).toBe(
    'antigravity-v2'
  )
  await settle()
  expect(
    shown.map((e) => (e.catalog.origin !== 'unknown' ? e.catalog.models[0].id : null))
  ).toEqual(['claude-v2', 'claude-agent-teams-v2', 'codex-v1', 'antigravity-v2'])
  stop()
})
