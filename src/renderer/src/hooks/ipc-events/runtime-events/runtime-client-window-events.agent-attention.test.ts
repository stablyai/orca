// A host's agent-attention notice must reach the parked session mirrors of that host (#70636).
import { describe, expect, it, vi } from 'vitest'
import { registerSessionMirrorAttentionWaker } from '@/runtime/web-session-tabs-sync/subscriptions/session-mirror-attention-wake'
import { emitRuntimeClientWindowEvent } from './runtime-client-window-events'

describe('runtime client window events: terminal agent attention', () => {
  it('wakes the session mirrors of the host that raised it', () => {
    const waker = vi.fn()
    const unregister = registerSessionMirrorAttentionWaker(waker)
    expect(
      emitRuntimeClientWindowEvent('env-wsl', {
        type: 'terminalAgentAttention',
        worktreeId: 'repo::/work/wt'
      })
    ).toBe(true)
    expect(waker).toHaveBeenCalledWith('env-wsl')
    unregister()
  })
})
