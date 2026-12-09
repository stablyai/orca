import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { PaneResumeHint } from '../../../../../../../shared/agent-session/lifecycle/resume/pane-resume-hint'
import { SESSION_TABS_ACTIVATE_RESUME_HINT_RUNTIME_CAPABILITY as CAP } from '../../../../../../../shared/remote-runtime/protocol/session-tabs-runtime-capabilities'

const cached = vi.hoisted(() => vi.fn<(env: string, cap: string) => boolean | null>())
const probe = vi.hoisted(() =>
  vi.fn<
    (env: string, caps: string[], timeoutMs?: number, optional?: string[]) => Promise<boolean[]>
  >()
)
vi.mock('@/runtime/rpc/compatibility/runtime-compatibility-cache', () => ({
  readCachedRuntimeEnvironmentCapability: cached
}))
vi.mock('@/runtime/rpc/compatibility/runtime-capability-proof', () => ({
  runtimeEnvironmentSupportsCapabilities: probe
}))
const { hostActivationResumeHintParams } = await import('./host-activation-resume-hint')

const HINT: PaneResumeHint = {
  agent: 'claude',
  providerSession: { key: 'session_id', id: 'saved-conversation' }
}

describe('the resume hint a mirrored pane offers its host', () => {
  beforeEach(() => {
    cached.mockReset()
    probe.mockReset()
  })

  it('goes with a user open to a host whose cached status advertises it, with no probe', async () => {
    cached.mockReturnValue(true)
    expect(await hostActivationResumeHintParams('wsl:ubuntu', 'user', () => HINT, 500)).toEqual({
      resumeHint: HINT
    })
    expect(cached).toHaveBeenCalledWith('wsl:ubuntu', CAP)
    expect(probe).not.toHaveBeenCalled()
  })

  it('is withheld from a host whose cached status lacks it, with no probe', async () => {
    cached.mockReturnValue(false)
    expect(await hostActivationResumeHintParams('wsl:ubuntu', 'user', () => HINT, 500)).toEqual({})
    expect(probe).not.toHaveBeenCalled()
  })

  it('probes an unknown host once, bounded and optional, and drops the hint if it cannot say', async () => {
    cached.mockReturnValue(null)
    probe.mockResolvedValueOnce([true])
    expect(await hostActivationResumeHintParams('wsl:ubuntu', 'user', () => HINT, 500)).toEqual({
      resumeHint: HINT
    })
    expect(probe).toHaveBeenCalledWith('wsl:ubuntu', [CAP], 500, [CAP])
    probe.mockRejectedValueOnce(new Error('offline'))
    expect(await hostActivationResumeHintParams('wsl:ubuntu', 'user', () => HINT, 500)).toEqual({})
  })

  it('never goes with an automatic open, and asks nothing then', async () => {
    cached.mockReturnValue(true)
    expect(await hostActivationResumeHintParams('wsl:ubuntu', 'automatic', () => HINT)).toEqual({})
    expect(cached).not.toHaveBeenCalled()
    expect(probe).not.toHaveBeenCalled()
  })
})
