import { describe, expect, it } from 'vitest'
import {
  buildHarnessSwitcherChatEntries,
  liveHarnessPick
} from './native-chat-harness-switcher-options'
import type { AgentPickerEntry } from '../../../../../../../shared/agent-launch/picker/agent-launch-picker'
import {
  agentPickerEntryOptions,
  agentPickerModels
} from '../../../../../../../shared/agent-launch/picker/agent-launch-picker-catalog'
import { agentLaunchSetupModelRows } from '@/components/agent/agent-launch-setup-option-rows'
import type { SessionOptionDescriptor } from '../../../../../../../shared/native-chat/input/native-chat-session-options'

const liveModel: SessionOptionDescriptor = {
  id: 'model',
  category: 'model',
  label: 'Model',
  transport: 'agent-session',
  settable: true,
  valueSource: 'reported',
  kind: {
    type: 'select',
    currentValue: 'claude-sonnet-4-6',
    choices: [
      { value: 'claude-sonnet-4-6', label: 'Sonnet 4.6' },
      { value: 'claude-custom-remote', label: 'Custom Remote Model', description: 'Host-only' }
    ]
  }
}

const liveEffort: SessionOptionDescriptor = {
  id: 'effort',
  category: 'thought_level',
  label: 'Effort',
  transport: 'agent-session',
  settable: true,
  valueSource: 'reported',
  kind: {
    type: 'select',
    currentValue: 'high',
    choices: [
      { value: 'medium', label: 'Medium' },
      { value: 'high', label: 'High' }
    ]
  }
}

const liveFastMode: SessionOptionDescriptor = {
  id: 'fastMode',
  category: 'mode',
  label: 'Fast mode',
  transport: 'agent-session',
  settable: true,
  valueSource: 'reported',
  kind: { type: 'boolean', currentValue: true }
}

const liveServiceTier: SessionOptionDescriptor = {
  id: 'serviceTier',
  category: 'mode',
  label: 'Speed',
  transport: 'agent-session',
  settable: true,
  valueSource: 'reported',
  kind: {
    type: 'select',
    currentValue: 'fast',
    choices: [
      { value: 'default', label: 'Standard' },
      { value: 'fast', label: 'Fast' }
    ]
  }
}

describe('buildHarnessSwitcherChatEntries', () => {
  it('populates live choices on a stub active entry, scoping efforts and Fast/Speed metadata to the current model', () => {
    const result = buildHarnessSwitcherChatEntries([], 'claude', 'claude', 'high', liveModel, [
      liveEffort,
      liveFastMode,
      liveServiceTier
    ])
    const active = result.find((entry) => entry.agent === 'claude')
    expect(active?.catalogRead).toBe('settled')
    expect(active?.catalog.origin).toBe('live-session')
    const models = active ? agentPickerModels(active, 'chat') : []
    expect(models.map((item) => item.id)).toEqual(['claude-sonnet-4-6', 'claude-custom-remote'])
    expect(models[0]?.efforts.map((choice) => choice.value)).toEqual(['medium', 'high'])
    expect(models[0]?.defaultEffort).toBe('high')
    expect(models[0]?.supportsFastMode).toBe(true)
    expect(models[0]?.defaultFastMode).toBe(true)
    expect(models[0]?.serviceTiers).toEqual([{ value: 'fast', label: 'Fast' }])
    expect(models[1]?.description).toBe('Host-only')
    expect(models[1]?.efforts).toEqual([])
    expect(models[1]?.defaultEffort).toBeUndefined()
    expect(models[1]?.supportsFastMode).toBeUndefined()
    expect(models[1]?.serviceTiers).toBeUndefined()
  })

  it('keeps an existing settled host catalog untouched', () => {
    const launcherEntry: AgentPickerEntry = {
      agent: 'claude',
      label: 'Claude',
      rows: [],
      surfaces: ['chat'],
      defaultSurface: 'chat',
      terminal: {},
      structured: {},
      catalog: {
        origin: 'probe',
        fetchedAt: 100,
        models: [
          {
            id: 'claude-sonnet-4-6',
            label: 'Claude Sonnet 4.6 (Catalog)',
            isDefault: true,
            supportsFastMode: true,
            efforts: [{ value: 'low', label: 'Low' }]
          },
          {
            id: 'claude-opus-4-6',
            label: 'Claude Opus 4.6',
            isDefault: false,
            efforts: []
          }
        ]
      },
      catalogRead: 'settled'
    }

    const result = buildHarnessSwitcherChatEntries(
      [launcherEntry],
      'claude',
      'claude',
      'high',
      liveModel,
      [liveEffort, liveFastMode, liveServiceTier]
    )
    const active = result[0]
    expect(active?.catalog).toBe(launcherEntry.catalog)
  })

  it('gives the running agent the chat surface when the host roster has no ready row for it', () => {
    const unavailableCursor: AgentPickerEntry = {
      agent: 'cursor',
      label: 'Cursor',
      rows: [{ kind: 'chat-unavailable', agent: 'cursor', reason: 'check-failed' }],
      surfaces: [],
      defaultSurface: 'chat',
      terminal: {},
      structured: {},
      catalog: { origin: 'unknown' }
    }
    const [running] = buildHarnessSwitcherChatEntries([unavailableCursor], 'cursor', 'cursor')
    expect(running?.surfaces).toContain('chat')
  })

  it('fills a switched Droid model menu when its catalog row was unknown', () => {
    const stops = ['low', 'medium', 'high', 'xhigh', 'max'].map((value) => ({
      value,
      label: value
    }))
    const droidEntry: AgentPickerEntry = {
      agent: 'droid',
      label: 'Droid',
      rows: [],
      surfaces: ['chat'],
      defaultSurface: 'chat',
      terminal: {},
      structured: {},
      catalog: {
        origin: 'live-session',
        fetchedAt: 100,
        models: [
          { id: 'claude-sonnet-5-6', label: 'Sonnet 5.6', isDefault: false, efforts: stops },
          {
            id: 'claude-opus-5-6',
            label: 'Opus 5.6',
            isDefault: false,
            efforts: [],
            effortsKnown: false as const
          }
        ]
      },
      catalogRead: 'settled'
    }
    const liveDroidModel: SessionOptionDescriptor = {
      ...liveModel,
      kind: {
        type: 'select',
        currentValue: 'claude-opus-5-6',
        choices: [
          { value: 'claude-sonnet-5-6', label: 'Sonnet 5.6' },
          { value: 'claude-opus-5-6', label: 'Opus 5.6' }
        ]
      }
    }
    const liveDroidEffort: SessionOptionDescriptor = {
      ...liveEffort,
      kind: {
        type: 'select',
        currentValue: 'high',
        choices: stops.map(({ value, label }) => ({ value, label }))
      }
    }

    const [active] = buildHarnessSwitcherChatEntries(
      [droidEntry],
      'droid',
      'droid',
      'high',
      liveDroidModel,
      [liveDroidEffort]
    )
    const models = active ? agentPickerModels(active, 'chat') : []
    const opus = models.find((model) => model.id === 'claude-opus-5-6')
    expect(opus?.efforts.map((choice) => choice.value)).toEqual([
      'low',
      'medium',
      'high',
      'xhigh',
      'max'
    ])
    expect(opus?.defaultEffort).toBe('high')
    expect(opus?.effortsKnown).toBeUndefined()
    const effort = active
      ? agentPickerEntryOptions(active, 'claude-opus-5-6', 'chat').find(
          (option) => option.id === 'effort'
        )
      : undefined
    expect(effort?.kind.type === 'select' ? effort.kind.choices : []).toHaveLength(5)
  })

  it('keeps a switched Droid model unknown while its live effort menu is pending', () => {
    const stops = ['low', 'medium', 'high', 'xhigh', 'max'].map((value) => ({
      value,
      label: value
    }))
    const droidEntry: AgentPickerEntry = {
      agent: 'droid',
      label: 'Droid',
      rows: [],
      surfaces: ['chat'],
      defaultSurface: 'chat',
      terminal: {},
      structured: {},
      catalog: {
        origin: 'live-session',
        fetchedAt: 100,
        models: [
          { id: 'claude-sonnet-5-6', label: 'Sonnet 5.6', isDefault: false, efforts: stops },
          {
            id: 'claude-opus-5-6',
            label: 'Opus 5.6',
            isDefault: false,
            efforts: [],
            effortsKnown: false as const
          }
        ]
      },
      catalogRead: 'settled'
    }
    const liveDroidModel: SessionOptionDescriptor = {
      ...liveModel,
      kind: {
        type: 'select',
        currentValue: 'claude-opus-5-6',
        choices: [
          { value: 'claude-sonnet-5-6', label: 'Sonnet 5.6' },
          { value: 'claude-opus-5-6', label: 'Opus 5.6' }
        ]
      }
    }

    const [active] = buildHarnessSwitcherChatEntries(
      [droidEntry],
      'droid',
      'droid',
      undefined,
      liveDroidModel,
      []
    )
    const models = active ? agentPickerModels(active, 'chat') : []
    const opus = models.find((model) => model.id === 'claude-opus-5-6')
    expect(opus?.efforts).toEqual([])
    expect(opus?.effortsKnown).toBe(false)
  })

  it('keeps a Kiro non-current model chat effort menu when merging live models', () => {
    const stops = ['low', 'medium', 'high', 'xhigh', 'max'].map((value) => ({
      value,
      label: value
    }))
    const kiroEntry: AgentPickerEntry = {
      agent: 'kiro',
      label: 'Kiro',
      rows: [],
      surfaces: ['chat'],
      defaultSurface: 'chat',
      terminal: {},
      structured: {},
      catalog: {
        origin: 'probe',
        fetchedAt: 100,
        models: [
          {
            id: 'claude-sonnet-4-5',
            label: 'Claude Sonnet 4.5',
            isDefault: false,
            efforts: [],
            chatEfforts: stops,
            effortsKnown: false as const
          },
          {
            id: 'claude-opus-4-5',
            label: 'Claude Opus 4.5',
            isDefault: false,
            efforts: [],
            chatEfforts: stops,
            effortsKnown: false as const
          }
        ]
      },
      catalogRead: 'settled'
    }
    const liveKiroModel: SessionOptionDescriptor = {
      ...liveModel,
      kind: {
        type: 'select',
        currentValue: 'claude-sonnet-4-5',
        choices: [
          { value: 'claude-sonnet-4-5', label: 'Claude Sonnet 4.5' },
          { value: 'claude-opus-4-5', label: 'Claude Opus 4.5' }
        ]
      }
    }
    const liveKiroEffort: SessionOptionDescriptor = {
      ...liveEffort,
      kind: { type: 'select', currentValue: 'high', choices: stops }
    }

    const [active] = buildHarnessSwitcherChatEntries(
      [kiroEntry],
      'kiro',
      'kiro',
      'high',
      liveKiroModel,
      [liveKiroEffort]
    )
    const models = active ? agentPickerModels(active, 'chat') : []
    const opus = models.find((model) => model.id === 'claude-opus-4-5')
    expect(opus?.efforts).toEqual([])
    expect(opus?.effortsKnown).toBe(false)
    expect(opus?.chatEfforts).toEqual(stops)
    const effort = active
      ? agentPickerEntryOptions(active, 'claude-opus-4-5', 'chat').find(
          (option) => option.id === 'effort'
        )
      : undefined
    expect(effort?.kind.type === 'select' ? effort.kind.choices : []).toHaveLength(5)
  })

  it('merges live-reported models missing from a stale host catalog for non-independent agents like pi', () => {
    const stalePiEntry: AgentPickerEntry = {
      agent: 'pi',
      label: 'Pi',
      rows: [],
      surfaces: ['chat'],
      defaultSurface: 'chat',
      terminal: {},
      structured: {},
      catalog: {
        origin: 'probe',
        fetchedAt: 100,
        models: [
          {
            id: 'openai/gpt-6.2-astra',
            label: 'GPT-6.2 Astra',
            isDefault: false,
            efforts: [{ value: 'high', label: 'high' }]
          }
        ]
      },
      catalogRead: 'settled'
    }
    const livePiModel: SessionOptionDescriptor = {
      id: 'model',
      category: 'model',
      label: 'Model',
      transport: 'agent-session',
      settable: true,
      valueSource: 'reported',
      kind: {
        type: 'select',
        currentValue: 'openai/gpt-6.2-astra',
        choices: [
          { value: '', label: 'Model not reported' },
          { value: 'openai/gpt-6.2-astra', label: 'GPT-6.2 Astra' },
          { value: 'openai/gpt-6.3-astra', label: 'GPT-6.3 Astra' }
        ]
      }
    }

    const [active] = buildHarnessSwitcherChatEntries(
      [stalePiEntry],
      'pi',
      'pi',
      'high',
      livePiModel
    )
    const models = active ? agentPickerModels(active, 'chat') : []
    expect(models.map((item) => item.id)).toEqual(['openai/gpt-6.2-astra', 'openai/gpt-6.3-astra'])
    expect(models[0]?.efforts).toEqual([{ value: 'high', label: 'high' }])
    expect(models[1]?.label).toBe('GPT-6.3 Astra')
  })
})

const claudeEntry = (
  catalog: AgentPickerEntry['catalog'],
  agent: AgentPickerEntry['agent'] = 'claude'
): AgentPickerEntry => ({
  agent,
  label: agent,
  rows: [],
  surfaces: ['chat'],
  defaultSurface: 'chat',
  terminal: {},
  structured: {},
  catalog,
  catalogRead: 'settled'
})

const versioned = [
  ['claude-opus-5-6', 'Opus 5.6'],
  ['claude-fable-5-2', 'Fable 5.2'],
  ['claude-sonnet-5-6', 'Sonnet 5.6'],
  ['claude-haiku-5-5', 'Haiku 5.5']
] as const
const aliases = ['opus', 'fable', 'sonnet', 'haiku'] as const

// The session-free host listing: versioned rows plus aliases naming the model they run.
const hostCatalog: AgentPickerEntry['catalog'] = {
  origin: 'probe',
  fetchedAt: 100,
  models: [
    ...versioned.map(([id, label], index) => ({
      id,
      label,
      resolvedModel: id,
      isDefault: index === 0,
      efforts: [
        { value: 'medium', label: 'Medium' },
        { value: 'high', label: 'High' }
      ]
    })),
    ...aliases.map((id, index) => ({
      id,
      label: id,
      resolvedModel: versioned[index][0],
      isDefault: false,
      efforts: []
    }))
  ]
}

// The running chat's model list: aliases already hidden, an unlisted current model appended.
const liveClaudeModel = (current: string): SessionOptionDescriptor => ({
  ...liveModel,
  kind: {
    type: 'select',
    currentValue: current,
    choices: [
      ...versioned.map(([value, label]) => ({ value, label })),
      ...aliases.map((value) => ({ value, label: value, hidden: true as const })),
      ...(versioned.some(([id]) => id === current) ? [] : [{ value: current, label: 'Opus 5.5' }])
    ]
  }
})

describe('harness switcher first frame matches the settled catalog', () => {
  const view = (entry: AgentPickerEntry, current: string) => {
    const rows = agentLaunchSetupModelRows(
      entry.agent,
      agentPickerModels(entry, 'chat'),
      current,
      '',
      false,
      false
    )
    const effort = agentPickerEntryOptions(entry, current, 'chat').find(
      (option) => option.id === 'effort'
    )
    return {
      // What a row paints: AgentPickerModelRow reads only these.
      rows: rows.rows.map(({ id, label, legacy, unlisted }) => ({ id, label, legacy, unlisted })),
      legacyCount: rows.legacyCount,
      efforts: effort?.kind.type === 'select' ? effort.kind.choices.map((c) => c.value) : []
    }
  }
  const frames = (
    current: string,
    live = liveClaudeModel(current),
    agent: AgentPickerEntry['agent'] = 'claude',
    catalog = hostCatalog
  ) =>
    [claudeEntry({ origin: 'unknown' }, agent), claudeEntry(catalog, agent)].map((entry) => {
      const [active] = buildHarnessSwitcherChatEntries([entry], agent, agent, 'high', live, [
        liveEffort
      ])
      return view(active!, current)
    })

  it('keeps an unlisted current model named, with its live levels, on both frames', () => {
    const [first, settled] = frames('claude-opus-5-5')
    expect(settled).toEqual(first)
    expect(settled.rows.map((row) => row.label)).toEqual([
      'Opus 5.6',
      'Fable 5.2',
      'Sonnet 5.6',
      'Haiku 5.5',
      'Opus 5.5'
    ])
    expect(settled.legacyCount).toBe(0)
    expect(settled.efforts).toEqual(['medium', 'high'])
  })

  it('paints the same rows for a chat on a listed model', () => {
    const [first, settled] = frames('claude-opus-5-6')
    expect(settled).toEqual(first)
    expect(settled.rows.map((row) => row.label)).toEqual([
      'Opus 5.6',
      'Fable 5.2',
      'Sonnet 5.6',
      'Haiku 5.5'
    ])
    expect(settled.legacyCount).toBe(0)
  })

  it('keeps the levels of a hidden fallback choice on the first frame', () => {
    const live = { ...liveClaudeModel('claude-opus-5-6'), fallbackModel: 'opus' }
    const [first] = frames('opus', live)
    expect(first.efforts).toEqual(['medium', 'high'])
  })

  it('never folds an older running model its listing lacks', () => {
    const codexCatalog: AgentPickerEntry['catalog'] = {
      origin: 'probe',
      fetchedAt: 100,
      models: [{ id: 'gpt-6.3-sol', label: 'GPT 6.3 Sol', isDefault: true, efforts: [] }]
    }
    const live: SessionOptionDescriptor = {
      ...liveModel,
      kind: {
        type: 'select',
        currentValue: 'gpt-6.2-sol',
        choices: [{ value: 'gpt-6.2-sol', label: 'GPT 6.2 Sol' }]
      }
    }
    const [first, settled] = frames('gpt-6.2-sol', live, 'codex', codexCatalog)
    expect(first.legacyCount).toBe(0)
    expect(settled.legacyCount).toBe(0)
    expect(settled.rows.map((row) => row.id)).toEqual(['gpt-6.3-sol', 'gpt-6.2-sol'])
  })
})

describe('liveHarnessPick', () => {
  it('ignores an unsettable defaulted model even when explicitly picked', () => {
    const model: SessionOptionDescriptor = { ...liveModel, valueSource: 'default', settable: false }
    expect(liveHarnessPick({ model: 'claude-sonnet-4-6' }, [model], undefined, true)).toEqual([])
  })
})
