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

it('normalizes effort labels once, not on every keystroke', () => {
  const efforts = ['low', 'medium', 'high', 'xhigh'].map((value) => ({ value, label: value }))
  const codex: AgentPickerEntry = {
    ...wide,
    agent: 'codex',
    label: 'Codex',
    catalog: {
      origin: 'probe',
      fetchedAt: 1,
      models: Array.from({ length: 2000 }, (_, i) => ({
        id: `code-${i}`,
        label: `Code ${i}`,
        isDefault: false,
        efforts
      }))
    }
  }
  searchAgentPickerModels([codex], 'code high')
  const split = vi.spyOn(String.prototype, 'split')
  searchAgentPickerModels([codex], 'code high')
  // 2,000 models with four levels each reuse their words instead of splitting 8,000 labels.
  expect(split.mock.calls.length).toBeLessThan(20)
})
