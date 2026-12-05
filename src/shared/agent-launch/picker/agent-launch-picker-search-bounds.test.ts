import { expect, it, vi } from 'vitest'
import { resolveAgentChoiceLayers } from '../choices/agent-choice-layers'
import type * as layers from '../choices/agent-choice-layers'
import { AGENT_PICKER_SEARCH_LIMIT, searchAgentPickerModels } from './agent-launch-picker-search'
import type { AgentPickerEntry } from './agent-launch-picker'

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

it("ranks other agents' matches by strength, so an exact word makes the cut", () => {
  const catalog = (
    agent: 'opencode' | 'claude',
    label: string,
    ids: string[]
  ): AgentPickerEntry => ({
    agent,
    label,
    rows: [],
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
  const rows = searchAgentPickerModels(
    [
      catalog('opencode', 'OpenCode', [
        ...Array.from({ length: 60 }, (_, i) => `llama-${i}`),
        'code-special'
      ]),
      catalog(
        'claude',
        'Claude',
        Array.from({ length: 24 }, (_, i) => `coder-${i}`)
      )
    ],
    'code'
  )
  expect(rows).toHaveLength(AGENT_PICKER_SEARCH_LIMIT)
  expect(rows.some((row) => row.model.id === 'code-special')).toBe(true)
})
