import { expect, it } from 'vitest'
import {
  currentAgentPickerAcquisition,
  demandAgentPickerModelEfforts,
  observeAgentPickerAcquisition,
  retryAgentPickerCatalog
} from './agent-launch-picker-acquisition'
import { projectAgentPickerEntries } from './agent-picker-catalog-jobs'
import { seedSettledEntries } from './agent-launch-picker-settled-cache'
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
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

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

it('keeps a settled support value visible while a reopen re-read is pending', () => {
  const entry: AgentPickerEntry = { ...ENTRY, structuredDefaultsPending: true }
  const support = { options: { effort: 'high' } }
  const [queued] = projectAgentPickerEntries(
    [entry],
    [entry],
    new Map([[0, { state: 'queued', hasSettled: true, value: support }]]),
    false
  )
  expect(queued.structuredDefaultsPending).toBe(false)
  expect(queued.structured.options).toEqual({ effort: 'high' })
  const [reopened] = projectAgentPickerEntries(
    [entry],
    [entry],
    new Map([[0, { state: 'pending', hasSettled: true, value: support }]]),
    true
  )
  expect(reopened.structuredDefaultsPending).toBe(false)
  expect(reopened.structured.options).toEqual({ effort: 'high' })
})

it('reopens with the last settled catalog and launch support while fresh reads run', async () => {
  const remoteEntry: AgentPickerEntry = {
    ...ENTRY,
    agent: 'pi',
    label: 'Pi',
    structuredDefaultsPending: true
  }
  const key = 'reopen-settled-entries'
  let shown: AgentPickerEntry[] = []
  const firstCatalog = deferred<AgentPickerEntry['catalog']>()
  const firstSupport = deferred<AgentPickerEntry['structured']>()
  const stopFirst = observeAgentPickerAcquisition(
    key,
    [remoteEntry],
    {
      catalog: () => firstCatalog.promise,
      support: () => firstSupport.promise
    },
    { publish: (entries) => (shown = entries), selected: () => 'pi' }
  )
  firstCatalog.resolve(catalog('model-a'))
  firstSupport.resolve({ options: { effort: 'high' } })
  await settle()
  expect(shown[0].catalog.origin !== 'unknown' && shown[0].catalog.models[0].id).toBe('model-a')
  expect(shown[0].structuredDefaultsPending).toBe(false)
  stopFirst()

  const seeded = currentAgentPickerAcquisition(key, [remoteEntry])
  expect(seeded?.[0].catalog.origin !== 'unknown' && seeded?.[0].catalog.models[0].id).toBe(
    'model-a'
  )
  expect(seeded?.[0].structuredDefaultsPending).toBe(false)

  const secondCatalog = deferred<AgentPickerEntry['catalog']>()
  const secondSupport = deferred<AgentPickerEntry['structured']>()
  const stopSecond = observeAgentPickerAcquisition(
    key,
    [remoteEntry],
    {
      catalog: () => secondCatalog.promise,
      support: () => secondSupport.promise
    },
    { publish: (entries) => (shown = entries), selected: () => 'pi' }
  )
  // The previous settled answers keep the setup controls usable until the fresh reads land.
  expect(shown[0].catalog.origin !== 'unknown' && shown[0].catalog.models[0].id).toBe('model-a')
  expect(shown[0].catalogRead).toBe('pending')
  expect(shown[0].structuredDefaultsPending).toBe(false)
  const reopened = agentLaunchSetupState(shown[0], agentPickerDraft(shown[0], 'chat'))
  expect(reopened.modelDisabled).toBe(false)

  secondCatalog.resolve(catalog('model-b'))
  secondSupport.resolve({ options: { effort: 'low' } })
  await settle()
  expect(shown[0].catalog.origin !== 'unknown' && shown[0].catalog.models[0].id).toBe('model-b')
  expect(shown[0].catalogRead).toBe('settled')
  expect(shown[0].structured.options).toEqual({ effort: 'low' })
  stopSecond()
})

it('evicts a settled catalog when the host reports it unavailable without a catalog', async () => {
  const entry: AgentPickerEntry = { ...ENTRY, agent: 'pi', label: 'Pi' }
  const key = 'reopen-unavailable-evicts-catalog'
  const stopFirst = observeAgentPickerAcquisition(
    key,
    [entry],
    { catalog: async () => catalog('model-a'), support: async () => undefined },
    { publish: () => {}, selected: () => 'pi' }
  )
  await settle()
  stopFirst()

  const unavailable: AgentPickerEntry['catalog'] = {
    origin: 'unknown',
    unavailable: { reason: 'notSignedIn' }
  }
  const stopSecond = observeAgentPickerAcquisition(
    key,
    [entry],
    { catalog: async () => unavailable, support: async () => undefined },
    { publish: () => {}, selected: () => 'pi' }
  )
  await settle()
  expect(seedSettledEntries(key, [entry])[0].catalog).toEqual({ origin: 'unknown' })
  stopSecond()
})

it('keeps the last settled catalog while a reopen read is still listing', async () => {
  const entry: AgentPickerEntry = { ...ENTRY, agent: 'pi', label: 'Pi' }
  const key = 'reopen-provisional-catalog-not-cached'
  let shown: AgentPickerEntry[] = []
  const stopFirst = observeAgentPickerAcquisition(
    key,
    [entry],
    { catalog: async () => catalog('model-a'), support: async () => undefined },
    { publish: (entries) => (shown = entries), selected: () => 'pi' }
  )
  await settle()
  stopFirst()

  const partial: AgentPickerEntry['catalog'] = {
    ...catalog('partial-model'),
    listingInProgress: true
  }
  const stopSecond = observeAgentPickerAcquisition(
    key,
    [entry],
    {
      catalog: async (_entry, wait) => (wait ? new Promise(() => {}) : partial),
      support: async () => undefined
    },
    { publish: (entries) => (shown = entries), selected: () => 'pi' }
  )
  await settle()
  expect(shown[0].catalog.origin !== 'unknown' && shown[0].catalog.models[0].id).toBe(
    'partial-model'
  )
  expect(shown[0].catalogRead).toBe('pending')
  const seeded = seedSettledEntries(key, [entry])
  expect(seeded[0].catalog.origin !== 'unknown' && seeded[0].catalog.models[0].id).toBe('model-a')
  stopSecond()
})

it('uses the failed support fallback when a prior support read was unsupported', async () => {
  const entry: AgentPickerEntry = { ...settingsLoadedEntry }
  const key = 'reopen-unsupported-support-fallback'
  let shown: AgentPickerEntry[] = []
  const stopFirst = observeAgentPickerAcquisition(
    key,
    [entry],
    { catalog: async () => neonCatalog, support: async () => undefined },
    { publish: (entries) => (shown = entries), selected: () => 'antigravity' }
  )
  await settle()
  stopFirst()

  const stopSecond = observeAgentPickerAcquisition(
    key,
    [entry],
    {
      catalog: async () => neonCatalog,
      support: async () => {
        throw new Error('selector_ambiguous')
      }
    },
    { publish: (entries) => (shown = entries), selected: () => 'antigravity' }
  )
  await settle()
  expect(shown[0].structuredDefaultsPending).toBe(false)
  expect(shown[0].structuredDefaultsUnread).toBe(true)
  stopSecond()
})
