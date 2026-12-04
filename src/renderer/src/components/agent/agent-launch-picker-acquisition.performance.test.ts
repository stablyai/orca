import { expect, it, vi } from 'vitest'
import type { AgentPickerEntry } from '../../../../shared/agent-launch/picker/agent-launch-picker'
import type { AgentPickerAcquisitionReads } from './agent-picker-inventory-source'
import {
  notifyAgentPickerSelectionChanged,
  observeAgentPickerAcquisition
} from './agent-launch-picker-acquisition'
import { callDesktopModelCatalog } from '../../runtime/rpc/calls/desktop-model-catalog-call'
import { readModelMenuCatalog } from '../../runtime/native-chat/model-catalogs/model-menu-catalog-read'

vi.mock('../../runtime/rpc/compatibility/runtime-compatibility-probe', () => ({
  ensureRuntimeEnvironmentCompatible: async () => null
}))
vi.mock('../../runtime/native-chat/model-catalogs/model-menu-invalidation', () => ({
  modelMenuRequestContext: () => '',
  subscribeModelMenuInvalidation: () => () => {}
}))

// Guards #40175's catalog admission budget when demand changes before native IPC settles.
it('holds the two catalog slots across invalidation and reopen until the host replies', async () => {
  const entries: AgentPickerEntry[] = (['claude', 'codex'] as const).map((agent) => ({
    agent,
    label: agent,
    rows: [],
    surfaces: ['chat'],
    defaultSurface: 'chat',
    terminal: { options: {} },
    structured: { options: {} },
    catalog: { origin: 'unknown' }
  }))
  const answer = { origin: 'probe', fetchedAt: 0, models: [] } satisfies AgentPickerEntry['catalog']
  const firstReads = Promise.withResolvers<AgentPickerEntry['catalog']>()
  const currentReads = Promise.withResolvers<AgentPickerEntry['catalog']>()
  const published = Promise.withResolvers<AgentPickerEntry[]>()
  let inFlight = 0
  let peak = 0
  let readCount = 0
  let invalidate: (() => void) | undefined
  const reads: AgentPickerAcquisitionReads = {
    catalog: async () => {
      inFlight += 1
      peak = Math.max(peak, inFlight)
      try {
        return await (++readCount <= 2 ? firstReads.promise : currentReads.promise)
      } finally {
        inFlight -= 1
      }
    },
    support: async () => undefined,
    subscribeInvalidation: (fn) => {
      invalidate = fn
      return () => (invalidate = undefined)
    }
  }
  const observer = {
    selected: () => undefined,
    publish: (next: AgentPickerEntry[]) => {
      if (next.every((entry) => entry.catalogRead === 'settled')) {
        published.resolve(next)
      }
    }
  }
  const open = () => observeAgentPickerAcquisition('physical-catalog-cap', entries, reads, observer)
  let stop = open()
  try {
    invalidate?.()
    stop()
    stop = open()
    invalidate?.()
    expect(inFlight).toBe(2)
    firstReads.resolve(answer)
    currentReads.resolve(answer)
    expect((await published.promise).map((entry) => entry.catalog)).toEqual([answer, answer])
    expect(peak).toBe(2)
  } finally {
    firstReads.resolve(answer)
    currentReads.resolve(answer)
    stop()
  }
})

// Guards #56843: a missing local IPC reply cannot consume admission slots forever.
it('admits the selected provider after obsolete catalog replies are lost', async () => {
  vi.useFakeTimers()
  const entries: AgentPickerEntry[] = (['claude', 'codex', 'pi'] as const).map((agent) => ({
    agent,
    label: agent,
    rows: [],
    surfaces: ['chat'],
    defaultSurface: 'chat',
    terminal: { options: {} },
    structured: { options: {} },
    catalog: { origin: 'unknown' }
  }))
  const answer = { origin: 'probe', fetchedAt: 0, models: [] } satisfies AgentPickerEntry['catalog']
  const shown = Promise.withResolvers<AgentPickerEntry['catalog']>()
  const lost = Promise.withResolvers<unknown>()
  vi.stubGlobal('window', {
    api: {
      runtime: {
        call: ({ params }: { params: string }) =>
          params === 'pi' ? Promise.resolve({ ok: true }) : lost.promise,
        cancelModelCatalogRead: () => lost.promise.then(() => undefined)
      }
    }
  })
  const reads: AgentPickerAcquisitionReads = {
    catalog: async (entry, _wait, signal) => {
      await callDesktopModelCatalog(entry.agent, signal)
      return answer
    },
    support: async () => undefined
  }
  const open = (selected: 'claude' | 'pi') =>
    observeAgentPickerAcquisition('lost-local-catalog-reply', entries, reads, {
      selected: () => selected,
      publish: (next) => {
        if (next[2].catalogRead === 'settled') {
          shown.resolve(next[2].catalog)
        }
      }
    })
  open('claude')()
  const stop = open('pi')
  try {
    await vi.advanceTimersByTimeAsync(91_000)
    await expect(shown.promise).resolves.toEqual(answer)
  } finally {
    stop()
    lost.resolve({ ok: true })
    vi.unstubAllGlobals()
    vi.useRealTimers()
  }
})

it('turns over one paired wait when the selected provider changes', async () => {
  vi.useFakeTimers()
  const entries: AgentPickerEntry[] = (['claude', 'codex', 'pi'] as const).map((agent) => ({
    agent,
    label: agent,
    rows: [],
    surfaces: ['chat'],
    defaultSurface: 'chat',
    terminal: { options: {} },
    structured: { options: {} },
    catalog: { origin: 'unknown' }
  }))
  const target = { kind: 'environment', environmentId: 'paired-catalog-host' } as const
  const result = { origin: 'probe', fetchedAt: 0, models: [] } satisfies AgentPickerEntry['catalog']
  const waiting = new Set<string>()
  const waitsBeforeSelected: string[][] = []
  let peak = 0
  let selected: AgentPickerEntry['agent'] = 'claude'
  let shown: AgentPickerEntry['catalog'] | undefined
  vi.stubGlobal('window', {
    api: {
      runtimeEnvironments: {
        call: async () => ({ ok: true, result: { ...result, listingInProgress: true } }),
        subscribe: async (
          { params }: { params: { agent: string; waitForListing: boolean } },
          callbacks: { onResponse: (answer: unknown) => void }
        ) => {
          if (params.agent === 'pi') {
            waitsBeforeSelected.push([...waiting])
          }
          waiting.add(params.agent)
          peak = Math.max(peak, waiting.size)
          if (params.agent === 'pi') {
            queueMicrotask(() => callbacks.onResponse({ ok: true, result }))
          }
          return { unsubscribe: () => waiting.delete(params.agent) }
        },
        cancelSubscription: async () => {}
      }
    }
  })
  const key = 'paired-selected-catalog'
  const stop = observeAgentPickerAcquisition(
    key,
    entries,
    {
      catalog: (entry, waited, signal) =>
        readModelMenuCatalog({ target, agent: entry.agent }, waited, signal),
      support: async () => undefined
    },
    {
      selected: () => selected,
      publish: (next) => {
        if (next[2].catalogRead === 'settled') {
          shown = next[2].catalog
        }
      }
    }
  )
  try {
    await vi.advanceTimersByTimeAsync(0)
    expect([...waiting]).toEqual(['claude', 'codex'])
    selected = 'pi'
    notifyAgentPickerSelectionChanged(key)
    await vi.advanceTimersByTimeAsync(0)
    expect(waitsBeforeSelected).toEqual([['codex']])
    expect(shown).toEqual(result)
    expect(peak).toBe(2)
  } finally {
    stop()
    await vi.advanceTimersByTimeAsync(0)
    vi.unstubAllGlobals()
    vi.useRealTimers()
  }
})
