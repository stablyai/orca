import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PaneResumeHint } from '../../../../../../../shared/agent-session/lifecycle/resume/pane-resume-hint'
import { SESSION_TABS_ACTIVATE_RESUME_HINT_RUNTIME_CAPABILITY } from '../../../../../../../shared/remote-runtime/protocol/session-tabs-runtime-capabilities'

const supports = vi.hoisted(() => vi.fn<(env: string, cap: string) => Promise<boolean>>())
vi.mock('@/runtime/rpc/compatibility/runtime-capability-proof', () => ({
  runtimeEnvironmentSupportsCapability: supports
}))
const { hostActivationResumeHintParams } = await import('./host-activation-resume-hint')

const HINT: PaneResumeHint = {
  agent: 'claude',
  providerSession: { key: 'session_id', id: 'saved-conversation' }
}

describe('the resume hint a mirrored pane offers its host', () => {
  beforeEach(() => {
    supports.mockReset()
  })

  it('goes with a user open to a host that advertises it', async () => {
    supports.mockResolvedValue(true)
    expect(await hostActivationResumeHintParams('wsl:ubuntu', 'user', () => HINT)).toEqual({
      resumeHint: HINT
    })
    expect(supports).toHaveBeenCalledWith(
      'wsl:ubuntu',
      SESSION_TABS_ACTIVATE_RESUME_HINT_RUNTIME_CAPABILITY
    )
  })

  it('is withheld from a host that does not advertise it, or cannot say', async () => {
    supports.mockResolvedValueOnce(false)
    expect(await hostActivationResumeHintParams('wsl:ubuntu', 'user', () => HINT)).toEqual({})
    supports.mockRejectedValueOnce(new Error('offline'))
    expect(await hostActivationResumeHintParams('wsl:ubuntu', 'user', () => HINT)).toEqual({})
  })

  it('never goes with an automatic open, and asks the host nothing then', async () => {
    supports.mockResolvedValue(true)
    expect(await hostActivationResumeHintParams('wsl:ubuntu', 'automatic', () => HINT)).toEqual({})
    expect(supports).not.toHaveBeenCalled()
  })
})
