import { describe, expect, it } from 'vitest'
import { isCustomAgentStatusHooksEnabled } from './agent-status-hooks-setting'

describe('isCustomAgentStatusHooksEnabled', () => {
  it('admits custom agents while status hooks are on and admission is not waiting', () => {
    expect(isCustomAgentStatusHooksEnabled({})).toBe(true)
    expect(
      isCustomAgentStatusHooksEnabled({ agentHookAdmission: { version: 3, phase: 'settled' } })
    ).toBe(true)
  })

  it('refuses custom agents when the user turned status hooks off or has not decided yet', () => {
    expect(isCustomAgentStatusHooksEnabled({ agentStatusHooksEnabled: false })).toBe(false)
    expect(
      isCustomAgentStatusHooksEnabled({ agentHookAdmission: { version: 3, phase: 'waiting' } })
    ).toBe(false)
  })
})
