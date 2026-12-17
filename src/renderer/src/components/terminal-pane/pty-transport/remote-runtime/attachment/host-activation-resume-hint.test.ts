import { describe, expect, it, vi } from 'vitest'
import type { PaneResumeHint } from '../../../../../../../shared/agent-session/lifecycle/resume/pane-resume-hint'
import { hostActivationResumeHintParams } from './host-activation-resume-hint'

const HINT: PaneResumeHint = {
  agent: 'claude',
  providerSession: { key: 'session_id', id: 'saved-conversation' }
}

describe('the resume hint a mirrored pane offers its host', () => {
  it('goes with a user open, whatever the client knows of the host yet', () => {
    expect(hostActivationResumeHintParams('user', () => HINT)).toEqual({ resumeHint: HINT })
  })

  it('is absent when the pane saved no conversation', () => {
    expect(hostActivationResumeHintParams('user', () => undefined)).toEqual({})
    expect(hostActivationResumeHintParams('user', undefined)).toEqual({})
  })

  it('never goes with an automatic open, and reads nothing then', () => {
    const readHint = vi.fn(() => HINT)
    expect(hostActivationResumeHintParams('automatic', readHint)).toEqual({})
    expect(readHint).not.toHaveBeenCalled()
  })
})
