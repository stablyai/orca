import { describe, expect, it, vi } from 'vitest'
import {
  registerSessionMirrorAttentionWaker,
  wakeSessionMirrorsForAgentAttention
} from './session-mirror-attention-wake'

describe('session mirror attention wake', () => {
  it('reaches every installed mirror until it unregisters', () => {
    const first = vi.fn()
    const second = vi.fn()
    const unregisterFirst = registerSessionMirrorAttentionWaker(first)
    const unregisterSecond = registerSessionMirrorAttentionWaker(second)

    wakeSessionMirrorsForAgentAttention('env-wsl')
    expect(first).toHaveBeenCalledWith('env-wsl')
    expect(second).toHaveBeenCalledWith('env-wsl')

    unregisterFirst()
    wakeSessionMirrorsForAgentAttention('env-wsl')
    expect(first).toHaveBeenCalledTimes(1)
    expect(second).toHaveBeenCalledTimes(2)
    unregisterSecond()
  })
})
