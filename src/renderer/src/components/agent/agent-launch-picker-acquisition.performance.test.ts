import { expect, it } from 'vitest'
import type { AgentPickerEntry } from '../../../../shared/agent-launch/picker/agent-launch-picker'
import type { AgentPickerAcquisitionReads } from './agent-picker-inventory-source'
import { observeAgentPickerAcquisition } from './agent-launch-picker-acquisition'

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
