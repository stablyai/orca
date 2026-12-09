import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PaneResumeHint } from '../../../../../../../shared/agent-session/lifecycle/resume/pane-resume-hint'
import { SESSION_TABS_ACTIVATE_RESUME_HINT_RUNTIME_CAPABILITY as CAP } from '../../../../../../../shared/remote-runtime/protocol/session-tabs-runtime-capabilities'

const cached = vi.hoisted(() => vi.fn<(env: string, cap: string) => boolean | null>())
vi.mock('@/runtime/rpc/compatibility/runtime-compatibility-cache', () => ({
  readCachedRuntimeEnvironmentCapability: cached
}))
const { hostActivationResumeHintParams } = await import('./host-activation-resume-hint')

const HINT: PaneResumeHint = {
  agent: 'claude',
  providerSession: { key: 'session_id', id: 'saved-conversation' }
}

describe('the resume hint a mirrored pane offers its host', () => {
  beforeEach(() => {
    cached.mockReset()
  })

  it('goes with a user open to a host whose cached status advertises it', () => {
    cached.mockReturnValue(true)
    expect(hostActivationResumeHintParams('wsl:ubuntu', 'user', () => HINT)).toEqual({
      resumeHint: HINT
    })
    expect(cached).toHaveBeenCalledWith('wsl:ubuntu', CAP)
  })

  it('is withheld when the cached status lacks it or is not known yet', () => {
    cached.mockReturnValue(false)
    expect(hostActivationResumeHintParams('wsl:ubuntu', 'user', () => HINT)).toEqual({})
    cached.mockReturnValue(null)
    expect(hostActivationResumeHintParams('wsl:ubuntu', 'user', () => HINT)).toEqual({})
  })

  it('never goes with an automatic open, and reads nothing then', () => {
    cached.mockReturnValue(true)
    const readHint = vi.fn(() => HINT)
    expect(hostActivationResumeHintParams('wsl:ubuntu', 'automatic', readHint)).toEqual({})
    expect(readHint).not.toHaveBeenCalled()
    expect(cached).not.toHaveBeenCalled()
  })
})
