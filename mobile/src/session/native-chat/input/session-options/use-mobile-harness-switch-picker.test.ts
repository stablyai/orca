import { describe, expect, it, vi } from 'vitest'
import type { MobileStructuredHarnessSwitch } from '../../agent-session/mobile-structured-agent-session-contract'
import {
  buildTargetSessionOptions,
  buildTargetSwitchPatch,
  harnessSwitchTargetWorktree
} from './use-mobile-harness-switch-picker'
import { harnessSwitchAgentOptions } from './mobile-harness-switch-agents'

vi.mock('react-native', () => ({ Platform: { OS: 'ios' } }))

const makeHarnessSwitch = (
  overrides: Partial<MobileStructuredHarnessSwitch> = {}
): MobileStructuredHarnessSwitch => ({
  activeAgent: 'codex',
  pendingSwitch: { agent: 'claude' },
  queuedSwitchAgent: null,
  selectedAgent: 'claude',
  switching: false,
  unavailableReason: null,
  switchTo: vi.fn(async () => true),
  cancelSwitch: vi.fn(async () => true),
  ...overrides
})

const CLAUDE_HOST = {
  catalog: {
    origin: 'probe' as const,
    fetchedAt: 1,
    models: [
      {
        id: 'claude-opus-4-7',
        label: 'Opus 4.7',
        isDefault: true,
        efforts: [
          { value: 'medium', label: 'Medium' },
          { value: 'high', label: 'High' },
          { value: 'max', label: 'Max' }
        ],
        defaultEffort: 'medium',
        supportsFastMode: true
      },
      {
        id: 'claude-sonnet-4-6',
        label: 'Sonnet 4.6',
        isDefault: false,
        efforts: [
          { value: 'low', label: 'Low' },
          { value: 'medium', label: 'Medium' },
          { value: 'high', label: 'High' }
        ],
        defaultEffort: 'medium',
        supportsFastMode: true
      },
      {
        id: 'claude-haiku-4-5',
        label: 'Haiku 4.5',
        isDefault: false,
        efforts: [],
        supportsFastMode: false
      }
    ]
  },
  seed: { model: 'claude-opus-4-7', effort: 'high' }
}

describe('mobile harness switch target options', () => {
  it('builds target model, effort, and fastMode descriptors from target catalog and seed', () => {
    const built = buildTargetSessionOptions({
      pendingSwitch: { agent: 'claude' },
      host: CLAUDE_HOST,
      disabled: false
    })
    expect(built.modelLabel).toBe('Opus 4.7')
    const ids = built.descriptors.map((d) => d.id)
    expect(ids).toEqual(expect.arrayContaining(['model', 'effort', 'fastMode']))
    const effort = built.descriptors.find((d) => d.id === 'effort')
    expect(effort?.kind.type === 'select' ? effort.kind.currentValue : undefined).toBe('high')
  })

  it('builds switch patches and drops unsupported options when target model changes', () => {
    const hs = makeHarnessSwitch({
      pickedTargetSelection: {
        agent: 'claude',
        options: { model: 'claude-opus-4-7', effort: 'high' }
      },
      targetModelLabel: 'Opus 4.7'
    })
    expect(
      buildTargetSwitchPatch({
        harnessSwitch: hs,
        host: CLAUDE_HOST,
        descriptorId: 'effort',
        value: 'medium'
      })
    ).toEqual({
      agent: 'claude',
      options: { model: 'claude-opus-4-7', effort: 'medium' },
      modelLabel: 'Opus 4.7'
    })
    expect(
      buildTargetSwitchPatch({
        harnessSwitch: hs,
        host: CLAUDE_HOST,
        descriptorId: 'model',
        value: 'claude-haiku-4-5'
      })
    ).toEqual({
      agent: 'claude',
      options: { model: 'claude-haiku-4-5' },
      modelLabel: 'Haiku 4.5'
    })
  })

  it('drops invalid effort values when the new model has narrower choices and ignores invalid picked/seeded choices', () => {
    const withMax = makeHarnessSwitch({
      pickedTargetSelection: {
        agent: 'claude',
        options: { model: 'claude-opus-4-7', effort: 'max' }
      },
      targetModelLabel: 'Opus 4.7'
    })
    expect(
      buildTargetSwitchPatch({
        harnessSwitch: withMax,
        host: CLAUDE_HOST,
        descriptorId: 'model',
        value: 'claude-sonnet-4-6'
      })
    ).toEqual({
      agent: 'claude',
      options: { model: 'claude-sonnet-4-6' },
      modelLabel: 'Sonnet 4.6'
    })

    const withValidEffort = makeHarnessSwitch({
      pickedTargetSelection: {
        agent: 'claude',
        options: { model: 'claude-opus-4-7', effort: 'high' }
      },
      targetModelLabel: 'Opus 4.7'
    })
    expect(
      buildTargetSwitchPatch({
        harnessSwitch: withValidEffort,
        host: CLAUDE_HOST,
        descriptorId: 'model',
        value: 'claude-sonnet-4-6'
      })
    ).toEqual({
      agent: 'claude',
      options: { model: 'claude-sonnet-4-6', effort: 'high' },
      modelLabel: 'Sonnet 4.6'
    })

    const built = buildTargetSessionOptions({
      pendingSwitch: { agent: 'claude', model: 'claude-sonnet-4-6', effort: 'max' },
      host: CLAUDE_HOST,
      disabled: false
    })
    const effort = built.descriptors.find((d) => d.id === 'effort')
    expect(effort?.kind.type === 'select' ? effort.kind.currentValue : undefined).toBe('medium')
    expect(effort?.valueSource).toBe('default')
  })

  it('resolves target worktree ids for folder workspaces while excluding floating and shared routes', () => {
    expect(harnessSwitchTargetWorktree('folder:bot-1')).toBe('id:folder:bot-1')
    expect(harnessSwitchTargetWorktree('folder:fw-1')).toBe('id:folder:fw-1')
    expect(harnessSwitchTargetWorktree('wt-123')).toBe('id:wt-123')
    expect(harnessSwitchTargetWorktree('id:wt-123')).toBe('id:wt-123')
    expect(harnessSwitchTargetWorktree('shared:env-1')).toBeUndefined()
    expect(harnessSwitchTargetWorktree('global-floating-terminal')).toBeUndefined()
    expect(harnessSwitchTargetWorktree('')).toBeUndefined()
  })

  it('keeps an active opencode session deduplicated when host default is Auto', () => {
    const options = harnessSwitchAgentOptions({
      registered: [{ agent: 'claude' }, { agent: 'opencode' }, { agent: 'opencode2' }],
      detectedAgents: ['claude', 'opencode', 'opencode2'],
      settings: { defaultTuiAgent: null, disabledTuiAgents: [] },
      openCodeDuplicate: { duplicate: true, major: 2 },
      activeAgent: 'opencode',
      selectedAgent: 'opencode'
    })
    expect(options.map((opt) => opt.agent)).toEqual(['claude', 'opencode'])
  })
})
