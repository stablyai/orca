import { expect, it, vi } from 'vitest'
import { resolveAgentChoiceLayers } from '../choices/agent-choice-layers'
import type * as layers from '../choices/agent-choice-layers'
import {
  AGENT_PICKER_SEARCH_LIMIT,
  searchAgentPickerModels,
  searchAgentPickerSetups
} from './agent-launch-picker-search'
import type { AgentPickerEntry } from './agent-launch-picker'
import type { NewTabAgentMenuRow } from './agent-launch-picker-rows'
import type { TuiAgent } from '../catalog/tui-agent'

vi.mock('../choices/agent-choice-layers', async (actual) => {
  const real = await actual<typeof layers>()
  return { ...real, resolveAgentChoiceLayers: vi.fn(real.resolveAgentChoiceLayers) }
})

it('bounds a named agent search however wide its catalog', () => {
  const entry = (
    models: number,
    agent: 'codex' | 'opencode' | 'claude' = 'codex'
  ): AgentPickerEntry => ({
    agent,
    label: `Wide ${agent}`,
    rows: [],
    surfaces: ['chat'],
    defaultSurface: 'chat',
    terminal: {},
    structured: {},
    catalog: {
      origin: 'probe',
      fetchedAt: 1,
      models: Array.from({ length: models }, (_, index) => ({
        id: `${agent}/model-${index}`,
        label: `Model ${index}`,
        isDefault: false,
        efforts: []
      }))
    },
    catalogRead: 'settled'
  })
  expect(searchAgentPickerModels([entry(200)], 'codex')).toHaveLength(AGENT_PICKER_SEARCH_LIMIT)
  expect(searchAgentPickerModels([entry(2000)], 'codex')).toHaveLength(AGENT_PICKER_SEARCH_LIMIT)
  // A wide catalog builds only the rows it shows.
  vi.mocked(resolveAgentChoiceLayers).mockClear()
  expect(searchAgentPickerModels([entry(2000)], 'model')).toHaveLength(24)
  expect(vi.mocked(resolveAgentChoiceLayers).mock.calls.length).toBeLessThanOrEqual(
    AGENT_PICKER_SEARCH_LIMIT
  )
  // Two named agents share the rows, so the narrow one isn't crowded out.
  const both = searchAgentPickerModels([entry(2000), entry(5, 'opencode')], 'wide')
  expect(both.filter((row) => row.entry.agent === 'opencode')).toHaveLength(5)
  // Every named agent gets a row before any gets a second.
  const three = searchAgentPickerModels(
    [entry(10), entry(10, 'opencode'), entry(10, 'claude')],
    'wide',
    4
  )
  expect(new Set(three.map((row) => row.entry.agent)).size).toBe(3)
  // An agent the query matches only by model keeps its row beside a wide named one.
  const byModel: AgentPickerEntry = {
    ...entry(0, 'claude'),
    label: 'Claude',
    catalog: {
      origin: 'probe',
      fetchedAt: 1,
      models: [{ id: 'claude/wide-special', label: 'Wide special', isDefault: false, efforts: [] }]
    }
  }
  // A named agent's own matches don't hold slots its list fills anyway.
  const coders: AgentPickerEntry = {
    ...entry(0, 'opencode'),
    label: 'OpenCode',
    catalog: {
      origin: 'probe',
      fetchedAt: 1,
      models: [
        ...Array.from({ length: 24 }, (_, i) => `coder-${i}`),
        ...Array.from({ length: 50 }, (_, i) => `llama-${i}`)
      ].map((id) => ({ id, label: id, isDefault: false, efforts: [] }))
    }
  }
  expect(searchAgentPickerModels([coders], 'code')).toHaveLength(AGENT_PICKER_SEARCH_LIMIT)
  // A match past a named agent's capped list still shows.
  const withCodeSpecial = (base: AgentPickerEntry): AgentPickerEntry => ({
    ...base,
    catalog: {
      origin: 'probe',
      fetchedAt: 1,
      models: [...Array.from({ length: 60 }, (_, i) => `llama-${i}`), 'code-special'].map((id) => ({
        id,
        label: id,
        isDefault: false,
        efforts: []
      }))
    }
  })
  expect(
    searchAgentPickerModels([withCodeSpecial(coders)], 'code').some(
      (row) => row.model.id === 'code-special'
    )
  ).toBe(true)
  // Past a named agent's share of the rows, and beside a wide named catalog, a match still shows.
  const withModels = (base: AgentPickerEntry, ids: string[]): AgentPickerEntry => ({
    ...base,
    catalog: {
      origin: 'probe',
      fetchedAt: 1,
      models: ids.map((id) => ({ id, label: id, isDefault: false, efforts: [] }))
    }
  })
  // An exact model match past the list shows even when the query also names the agent by prefix.
  const codex = withCodeSpecial({ ...entry(0), label: 'Codex' })
  expect(
    searchAgentPickerModels([codex], 'code').some((row) => row.model.id === 'code-special')
  ).toBe(true)
  // A model matching only the agent's own name isn't promoted past the list.
  const named = withModels({ ...entry(0), label: 'Codex' }, [
    ...Array.from({ length: 60 }, (_, i) => `llama-${i}`),
    'codex-special'
  ])
  expect(
    searchAgentPickerModels([named], 'codex').some((row) => row.model.id === 'codex-special')
  ).toBe(false)
  // One named agent's tied matches don't push out another named agent's match.
  const tied = searchAgentPickerModels(
    [
      withModels(
        { ...entry(0), label: 'Codex' },
        Array.from({ length: 60 }, (_, i) => `code-codex-${i}`)
      ),
      withModels({ ...coders, label: 'OpenCode' }, [
        ...Array.from({ length: 60 }, (_, i) => `llama-${i}`),
        'code-special'
      ])
    ],
    'code'
  )
  expect(tied.some((row) => row.model.id === 'code-special')).toBe(true)
  const forty = Array.from({ length: 39 }, (_, i) => `model-${i}`)
  const shares = searchAgentPickerModels(
    [
      withModels({ ...coders, label: 'OpenCode' }, [...forty, 'code-special']),
      withModels({ ...entry(0), label: 'Codex' }, [...forty, 'model-x'])
    ],
    'code'
  )
  expect(shares.some((row) => row.model.id === 'code-special')).toBe(true)
  const beside = searchAgentPickerModels(
    [
      withModels(
        { ...coders, label: 'OpenCode' },
        Array.from({ length: 60 }, (_, i) => `coder-${i}`)
      ),
      withModels({ ...entry(0, 'claude'), label: 'Claude' }, ['code-special'])
    ],
    'code'
  )
  expect(beside.some((row) => row.entry.agent === 'claude')).toBe(true)
  expect(
    searchAgentPickerModels([entry(2000), byModel], 'wide').some(
      (row) => row.model.label === 'Wide special'
    )
  ).toBe(true)
})

const catalog = (
  agent: TuiAgent,
  label: string,
  ids: string[],
  rows: NewTabAgentMenuRow[] = []
): AgentPickerEntry => ({
  agent,
  label,
  rows,
  surfaces: ['chat'],
  defaultSurface: 'chat',
  terminal: {},
  structured: {},
  catalog: {
    origin: 'probe',
    fetchedAt: 1,
    models: ids.map((id) => ({ id, label: id, isDefault: false, efforts: [] }))
  },
  catalogRead: 'settled'
})
const ids = (count: number, id: (i: number) => string) =>
  Array.from({ length: count }, (_, i) => id(i))
const ready = (agent: TuiAgent): NewTabAgentMenuRow[] => [{ kind: 'cli', agent }]

it("ranks other agents' matches by strength, so an exact word makes the cut", () => {
  const rows = searchAgentPickerModels(
    [
      catalog('opencode', 'OpenCode', [...ids(60, (i) => `llama-${i}`), 'code-special']),
      catalog(
        'claude',
        'Claude',
        ids(24, (i) => `coder-${i}`)
      )
    ],
    'code'
  )
  expect(rows).toHaveLength(AGENT_PICKER_SEARCH_LIMIT)
  expect(rows.some((row) => row.model.id === 'code-special')).toBe(true)
})

it("shares tied matches so wide catalogs don't hide another agent's models", () => {
  const rows = searchAgentPickerModels(
    [
      catalog(
        'grok',
        'Grok',
        ids(60, (i) => `gemini-${i}`),
        ready('grok')
      ),
      catalog(
        'opencode',
        'OpenCode',
        ids(60, (i) => `google/gemini-${i}`),
        ready('opencode')
      ),
      catalog(
        'antigravity',
        'Antigravity',
        ids(3, (i) => `gemini-3-${i}`),
        ready('antigravity')
      ),
      catalog(
        'cursor',
        'Cursor',
        ids(3, (i) => `gemini-c${i}`),
        ready('cursor')
      ),
      catalog(
        'copilot',
        'Copilot',
        ids(9, (i) => `gemini-2-${i}`),
        [{ kind: 'chat', agent: 'copilot', setup: true }]
      )
    ],
    'gemini'
  )
  // Ready agents share the rows before one the host would set up, each agent's rows together.
  expect(rows.map((row) => row.entry.agent)).toEqual([
    ...Array(9).fill('grok'),
    ...Array(9).fill('opencode'),
    ...Array(3).fill('antigravity'),
    ...Array(3).fill('cursor')
  ])
  expect(rows[0].model.id).toBe('gemini-0')
})

it("keeps the default agent's tied setups first in the launch menu", () => {
  // Entries arrive default agent first, so Claude leads the ties.
  const entries = [
    catalog(
      'claude',
      'Claude',
      ['claude-opus-4-1', 'claude-opus-4-5', 'claude-opus-5-5', 'claude-sonnet-5'],
      ready('claude')
    ),
    catalog(
      'opencode',
      'OpenCode',
      [
        'anthropic/claude-opus-4-1',
        'anthropic/claude-opus-4-5',
        'anthropic/claude-opus-5-5',
        'openrouter/anthropic/claude-opus-5-5'
      ],
      ready('opencode')
    ),
    catalog('copilot', 'Copilot', ['claude-opus-4.1', 'claude-opus-4.5'], ready('copilot')),
    catalog('cursor', 'Cursor', ['claude-opus-4.8', 'claude-opus-4.8-thinking'], ready('cursor'))
  ]
  expect(
    searchAgentPickerSetups(entries, 'opus').map(({ entry, model }) => `${entry.agent} ${model.id}`)
  ).toEqual([
    'claude claude-opus-5-5',
    'opencode anthropic/claude-opus-4-1',
    'opencode anthropic/claude-opus-4-5',
    'opencode anthropic/claude-opus-5-5',
    'opencode openrouter/anthropic/claude-opus-5-5',
    'copilot claude-opus-4.1',
    // Superseded Claude versions are legacy: searched, they rank after every current setup.
    'claude claude-opus-4-1',
    'claude claude-opus-4-5'
  ])
})
