import { describe, expect, it } from 'vitest'
import { OrcaRuntimeService } from '../../orca-runtime'
import {
  verifyAgentPromptSubmission,
  type AgentPromptActivity
} from '../input/agent-prompt-submission-verification'

const BASELINE: AgentPromptActivity = {
  generation: 1,
  permissionSequence: 0,
  workingSequence: 0,
  explicitWorkingStartedAt: null,
  outputSequence: 0,
  status: 'idle'
}

function activity(overrides: Partial<AgentPromptActivity>): AgentPromptActivity {
  return { ...BASELINE, ...overrides }
}

class PermissionHoldProbeRuntime extends OrcaRuntimeService {
  isHoldActive(baseline: AgentPromptActivity, current: AgentPromptActivity): boolean {
    return this.isAgentPromptPermissionBlocked(baseline, current)
  }
}

describe('agent prompt permission hold release (#79369)', () => {
  it('releases a counter-only permission rise once the status settles back to idle', () => {
    const runtime = new PermissionHoldProbeRuntime(null)
    expect(
      runtime.isHoldActive(BASELINE, activity({ permissionSequence: 1, status: 'idle' }))
    ).toBe(false)
  })

  it('still holds while a permission status is live or the status has not settled', () => {
    const runtime = new PermissionHoldProbeRuntime(null)
    expect(runtime.isHoldActive(BASELINE, activity({ status: 'permission' }))).toBe(true)
    expect(
      runtime.isHoldActive(BASELINE, activity({ permissionSequence: 1, status: 'permission' }))
    ).toBe(true)
    expect(runtime.isHoldActive(BASELINE, activity({ permissionSequence: 1, status: null }))).toBe(
      true
    )
  })

  it('lets the pre-Enter verification pass a stale counter alarm and still blocks a live permission status', async () => {
    const stale = activity({ permissionSequence: 1, status: 'idle' })
    await expect(
      verifyAgentPromptSubmission({
        baseline: BASELINE,
        readActivity: () => stale,
        timeoutMs: 80,
        pollMs: 20
      })
    ).rejects.toThrow('agent_prompt_stalled')

    await expect(
      verifyAgentPromptSubmission({
        baseline: BASELINE,
        readActivity: () => activity({ permissionSequence: 1, status: 'permission' }),
        timeoutMs: 200,
        pollMs: 20
      })
    ).rejects.toThrow('agent_prompt_blocked')
  })
})
