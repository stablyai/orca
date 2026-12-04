import { afterEach, expect, it, vi } from 'vitest'
import { searchAgentPickerModels } from './agent-launch-picker-search'
import type { AgentPickerEntry } from './agent-launch-picker'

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
