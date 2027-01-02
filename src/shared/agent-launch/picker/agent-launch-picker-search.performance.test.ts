import { afterEach, expect, it, vi } from 'vitest'
import { searchAgentPickerModels } from './agent-launch-picker-search'
import type { AgentPickerEntry } from './agent-launch-picker'

// Perf contract from #57083: typing in a 2,000-model picker must stay off the full catalog.
afterEach(() => vi.restoreAllMocks())

const wide: AgentPickerEntry = {
  agent: 'opencode',
  label: 'OpenCode',
  rows: [],
  surfaces: ['chat'],
  defaultSurface: 'chat',
  terminal: {},
  structured: {},
  catalog: {
    origin: 'probe',
    fetchedAt: 1,
    models: Array.from({ length: 2000 }, (_, i) => ({
      id: `p/model-${i}`,
      label: `Model ${i}`,
      isDefault: false,
      efforts: []
    }))
  },
  catalogRead: 'settled'
}

it('normalizes a kept catalog once, not on every keystroke', () => {
  searchAgentPickerModels([wide], 'mo')
  const split = vi.spyOn(String.prototype, 'split')
  searchAgentPickerModels([wide], 'mod')
  // Only the query itself is split again; the 2,000 models reuse their words.
  expect(split.mock.calls.length).toBeLessThan(20)
})

it('rejects a match that cannot displace a full list in one comparison', () => {
  searchAgentPickerModels([wide], 'model')
  const scans = vi.spyOn(Array.prototype, 'findIndex')
  searchAgentPickerModels([wide], 'model')
  // 2,000 tied matches fill 24 rows; only those 24 inserts look for their place.
  expect(scans.mock.calls.length).toBeLessThan(100)
})

it('keeps a 2,000-model fuzzy miss off per-model typed-buffer allocations', () => {
  searchAgentPickerModels([wide], 'abcdefgh')
  searchAgentPickerModels([wide], 'mode1x')
  const ints = vi.spyOn(globalThis, 'Int32Array')
  const bytes = vi.spyOn(globalThis, 'Uint8Array')
  const floats = vi.spyOn(globalThis, 'Float64Array')
  searchAgentPickerModels([wide], 'abcdefgh')
  searchAgentPickerModels([wide], 'mode1x')
  // Banded edit rows, word-start masks and shown scores are preallocated/cached, not rebuilt per model and keystroke.
  expect(ints.mock.calls.length).toBe(0)
  expect(bytes.mock.calls.length).toBe(0)
  expect(floats.mock.calls.length).toBe(0)
})
