import { describe, expect, it } from 'vitest'
import { applyAgentPermissionMode, resolveTuiAgentPermissionMode } from './tui-agent-permissions'

describe('Step Code permission presets', () => {
  it('selects full access only when Orca requests it', () => {
    expect(resolveTuiAgentPermissionMode({ agent: 'step' })).toBe('manual')
    expect(
      resolveTuiAgentPermissionMode({
        agent: 'step',
        agentEnv: { STEP_PERMISSION_PRESET: 'full-access' }
      })
    ).toBe('yolo')
  })

  it('sets and clears the official full-access preset', () => {
    const selected = applyAgentPermissionMode({ mode: 'yolo', agent: 'step' })
    expect(selected.agentDefaultEnv.step).toEqual({ STEP_PERMISSION_PRESET: 'full-access' })

    const cleared = applyAgentPermissionMode({
      mode: 'manual',
      agent: 'step',
      agentDefaultEnv: { step: { STEP_PERMISSION_PRESET: 'full-access' } }
    })
    expect(cleared.agentDefaultEnv.step).toEqual({})
  })
})
