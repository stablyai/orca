import { describe, expect, it, vi } from 'vitest'

const { callStructuredAgentSession } = vi.hoisted(() => ({
  callStructuredAgentSession: vi.fn()
}))

vi.mock('@/runtime/native-chat/requests/structured-agent-session-call', () => ({
  callStructuredAgentSession
}))

import { readAgentPickerLaunchSupport } from './agent-launch-picker-host-reads'

const TARGET = { kind: 'environment', environmentId: 'env-1' } as const

describe('readAgentPickerLaunchSupport', () => {
  it('returns an empty settled structured choice when createSupport succeeds without seedOptions', async () => {
    callStructuredAgentSession.mockResolvedValueOnce({ supported: true })

    await expect(readAgentPickerLaunchSupport(TARGET, 'id:wt-1', 'pi')).resolves.toEqual({
      options: {}
    })
  })

  it('returns undefined when createSupport reports unsupported', async () => {
    callStructuredAgentSession.mockResolvedValueOnce({ supported: false, reason: 'agent' })

    await expect(readAgentPickerLaunchSupport(TARGET, 'id:wt-1', 'pi')).resolves.toBeUndefined()
  })

  it('preserves valid seedOptions returned by createSupport', async () => {
    callStructuredAgentSession.mockResolvedValueOnce({
      supported: true,
      seedOptions: { model: 'anthropic/claude-sonnet-4-5', effort: 'high' }
    })

    await expect(readAgentPickerLaunchSupport(TARGET, 'id:wt-1', 'pi')).resolves.toEqual({
      model: 'anthropic/claude-sonnet-4-5',
      options: { effort: 'high' }
    })
  })
})
