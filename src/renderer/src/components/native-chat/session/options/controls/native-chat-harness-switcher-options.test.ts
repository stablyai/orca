import { describe, expect, it } from 'vitest'
import {
  buildHarnessSwitcherChatEntries,
  liveHarnessPick
} from './native-chat-harness-switcher-options'
import type { AgentPickerEntry } from '../../../../../../../shared/agent-launch/picker/agent-launch-picker'
import { agentPickerModels } from '../../../../../../../shared/agent-launch/picker/agent-launch-picker-catalog'
import type { SessionOptionDescriptor } from '../../../../../../../shared/native-chat/input/native-chat-session-options'
import {
  resolveEffectiveNativeChatModelId,
  withTrackedNativeChatModel
} from '../../../../../../../shared/native-chat/input/session-options/native-chat-session-option-snapshot'
import { structuredAgentSessionShownModel } from '../../../../../../../shared/agent-session/options/view/structured-agent-session-option-snapshot'
import type { AgentSessionOptionCatalog } from '../../../../../../../shared/agent-session/options/catalog-providers/agent-session-option-catalog-types'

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

  it('replaces bare qoder-cn probe rows with matching live ACP choices instead of duplicating them', () => {
    const qoderEntry: AgentPickerEntry = {
      agent: 'qoder-cn',
      label: 'Qoder CN',
      rows: [],
      surfaces: ['chat'],
      defaultSurface: 'chat',
      terminal: {},
      structured: {},
      catalog: {
        origin: 'probe',
        fetchedAt: 100,
        models: [
          { id: 'Auto', label: 'Auto', isDefault: true, efforts: [], effortsKnown: false },
          {
            id: 'DeepSeek-Flash',
            label: 'DeepSeek-Flash',
            isDefault: false,
            efforts: [],
            effortsKnown: false
          },
          {
            id: 'ProbeOnly',
            label: 'ProbeOnly',
            isDefault: false,
            efforts: [],
            effortsKnown: false
          }
        ]
      },
      catalogRead: 'settled'
    }
    const liveQoderModel: SessionOptionDescriptor = {
      id: 'model',
      category: 'model',
      label: 'Model',
      transport: 'agent-session',
      settable: true,
      valueSource: 'reported',
      kind: {
        type: 'select',
        currentValue: 'dfmodel',
        choices: [
          { value: 'auto', label: 'Auto (default)' },
          { value: 'dfmodel', label: 'DeepSeek-Flash' },
          { value: 'liveonly', label: 'Live-Only' }
        ]
      }
    }

    const [active] = buildHarnessSwitcherChatEntries(
      [qoderEntry],
      'qoder-cn',
      'qoder-cn',
      'high',
      liveQoderModel,
      [liveEffort]
    )
    const models = active ? agentPickerModels(active, 'chat') : []
    expect(models.map((item) => item.id)).toEqual(['auto', 'dfmodel', 'ProbeOnly', 'liveonly'])
    expect(models[0]?.isDefault).toBe(true)
    expect(models[1]?.efforts.map((choice) => choice.value)).toEqual(['medium', 'high'])
    expect(models[2]?.label).toBe('ProbeOnly')
    expect(models[3]?.label).toBe('Live-Only')

    const nonQoder = { ...qoderEntry, agent: 'pi' as const }
    const [piActive] = buildHarnessSwitcherChatEntries(
      [nonQoder],
      'pi',
      'pi',
      undefined,
      liveQoderModel
    )
    expect(agentPickerModels(piActive!, 'chat').map((item) => item.id)).toEqual([
      'Auto',
      'DeepSeek-Flash',
      'ProbeOnly',
      'auto',
      'dfmodel',
      'liveonly'
    ])
  })

  it('reconciles a saved qoder-cn display name without duplicating or losing selection', () => {
    const mergedModels = [
      { id: 'auto', label: 'Auto (default)', options: [] },
      { id: 'dfmodel', label: 'DeepSeek-Flash', options: [] }
    ]
    const catalog: AgentSessionOptionCatalog = {
      agent: 'qoder-cn',
      modelApply: 'live',
      defaultModelIsCliDefault: true,
      models: mergedModels
    }
    const saved = { value: 'Auto', source: 'applied' as const }
    const reconciled = withTrackedNativeChatModel(catalog, mergedModels, {
      agent: 'qoder-cn',
      model: saved
    })
    expect(reconciled.map((m) => m.id)).toEqual(['auto', 'dfmodel'])

    const shown = structuredAgentSessionShownModel(catalog, reconciled, {
      agent: 'qoder-cn',
      values: { model: saved }
    })
    expect(shown.shown.currentId).toBe('auto')
    expect(shown.controlsModelId).toBe('auto')
    expect(
      resolveEffectiveNativeChatModelId(catalog, reconciled, {
        agent: 'qoder-cn',
        model: saved,
        valuesByModel: {},
        valuesWithoutModel: {}
      })
    ).toBe('auto')

    // Even if a caller passes a legacy bare display-name duplicate alongside the ACP key, skip it.
    const mergedEntry: AgentPickerEntry = {
      agent: 'qoder-cn',
      label: 'Qoder',
      rows: [],
      surfaces: ['chat'],
      defaultSurface: 'chat',
      terminal: {},
      structured: {},
      catalog: {
        origin: 'live-session',
        fetchedAt: 10,
        models: [
          { id: 'auto', label: 'Auto (default)', isDefault: true, efforts: [] },
          { id: 'dfmodel', label: 'DeepSeek-Flash', isDefault: false, efforts: [] }
        ]
      },
      catalogRead: 'settled'
    }
    const [active] = buildHarnessSwitcherChatEntries(
      [mergedEntry],
      'qoder-cn',
      'qoder-cn',
      undefined,
      {
        ...liveModel,
        kind: {
          type: 'select',
          currentValue: 'Auto',
          choices: [
            { value: 'auto', label: 'Auto (default)' },
            { value: 'dfmodel', label: 'DeepSeek-Flash' },
            { value: 'Auto', label: 'Auto' }
          ]
        }
      },
      [liveEffort]
    )
    const pickerModels = active ? agentPickerModels(active, 'chat') : []
    expect(pickerModels.map((item) => item.id)).toEqual(['auto', 'dfmodel'])
  })
})

describe('liveHarnessPick', () => {
  it('ignores an unsettable defaulted model even when explicitly picked', () => {
    const model: SessionOptionDescriptor = { ...liveModel, valueSource: 'default', settable: false }
    expect(liveHarnessPick({ model: 'claude-sonnet-4-6' }, [model], undefined, true)).toEqual([])
  })
})
