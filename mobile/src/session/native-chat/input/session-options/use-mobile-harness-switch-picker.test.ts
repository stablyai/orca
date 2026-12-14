import { describe, expect, it, vi } from 'vitest'
import type { MobileStructuredHarnessSwitch } from '../../agent-session/mobile-structured-agent-session-contract'
import {
  buildTargetSessionOptions,
  buildTargetSwitchPatch
} from './use-mobile-harness-switch-picker'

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
})
