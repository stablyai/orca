import { describe, expect, it } from 'vitest'
import { buildHarnessSwitcherChatEntries } from './native-chat-harness-switcher-options'
import type { AgentPickerEntry } from '../../../../../../../shared/agent-launch/picker/agent-launch-picker'
import { agentPickerModels } from '../../../../../../../shared/agent-launch/picker/agent-launch-picker-catalog'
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

  it('appends missing live model choices without duplicating or overwriting existing catalog entries', () => {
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
    expect(active?.catalog.origin).toBe('probe')
    if (active?.catalog.origin !== 'unknown') {
      expect(active?.catalog.models.map((item) => item.id)).toEqual([
        'claude-sonnet-4-6',
        'claude-opus-4-6',
        'claude-custom-remote'
      ])
      expect(active?.catalog.models[0]).toMatchObject({
        id: 'claude-sonnet-4-6',
        label: 'Claude Sonnet 4.6 (Catalog)',
        supportsFastMode: true
      })
      expect(active?.catalog.models[2]).toMatchObject({
        id: 'claude-custom-remote',
        label: 'Custom Remote Model',
        description: 'Host-only',
        efforts: []
      })
    }
  })
})
