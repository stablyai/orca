import { expect, it } from 'vitest'
import { searchAgentPickerModels } from './agent-launch-picker-search'
import type { AgentPickerEntry } from './agent-launch-picker'

const entry = (agent: 'claude' | 'codex', label: string, model: string): AgentPickerEntry => ({
  agent,
  label,
  aliases: agent === 'claude' ? ['claude code'] : undefined,
  rows: [],
  surfaces: ['chat'],
  defaultSurface: 'chat',
  terminal: {},
  structured: {},
  catalog: {
    origin: 'probe',
    fetchedAt: 1,
    models: [{ id: model, label: model, efforts: [], isDefault: false }]
  },
  catalogRead: 'settled'
})

it('finds a model under another agent and an agent alias', () => {
  const entries = [entry('claude', 'Claude', 'Opus 5.5'), entry('codex', 'Codex', 'GPT 6.1')]
  expect(searchAgentPickerModels(entries, 'gpt 6.1').map((result) => result.entry.agent)).toEqual([
    'codex'
  ])
  expect(
    searchAgentPickerModels(entries, 'claude code').map((result) => result.entry.agent)
  ).toEqual(['claude'])
})
