import { expect, it, vi } from 'vitest'
import type { AgentPickerEntry } from '../../../../shared/agent-launch/picker/agent-launch-picker'
import type { AgentPickerAcquisitionReads } from './agent-picker-inventory-source'
import { observeAgentPickerAcquisition } from './agent-launch-picker-acquisition'
import { callDesktopModelCatalog } from '../../runtime/rpc/calls/desktop-model-catalog-call'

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
        cancelModelCatalogRead: () => {}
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
