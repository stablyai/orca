import { describe, expect, it, vi } from 'vitest'
import { readOrcaPushPayload } from '../payload-identity/push-payload'

vi.mock('../../host-catalog/host-store', () => ({ loadHosts: vi.fn() }))
vi.mock('../../transport/connection/host-logical-client', () => ({
  openHostLogicalClient: vi.fn()
}))

const { outcomeForResult, respondToPrompt } = await import('./prompt-action-respond')

const fcmData = {
  hostFingerprint: 'abcd',
  category: 'orca.prompt',
  prompt: JSON.stringify({
    promptId: 'term:pty:0123456789abcdef0123',
    options: [{ optionId: 'allow_always', label: 'Always', role: 'approve-always' }]
  })
}

describe('outcomeForResult', () => {
  it.each([
    [{ ok: true }, 'answered'],
    [{ ok: false, reason: 'stale' }, 'stale'],
    [{ ok: false, reason: 'not_found' }, 'stale'],
    [{ ok: false, reason: 'rejected' }, 'unavailable'],
    [{ ok: false, reason: 'unavailable' }, 'unavailable']
  ] as const)('%j -> %s', (result, expected) => {
    expect(outcomeForResult(result)).toBe(expected)
  })
})

describe('respondToPrompt', () => {
  it('reads the flat FCM payload and refuses one-tap Allow on an always-only prompt', async () => {
    const payload = readOrcaPushPayload(fcmData)
    expect(payload?.prompt?.promptId).toBe('term:pty:0123456789abcdef0123')
    // No host lookup or RPC is reached: the mocks above would return undefined and fail the call.
    expect(await respondToPrompt({ payload: payload!, decision: 'allow', operationId: 'op' })).toBe(
      'needs-phone'
    )
  })

  it('sends the user to the phone when the push carried no prompt', async () => {
    const payload = readOrcaPushPayload({ hostFingerprint: 'abcd' })
    expect(await respondToPrompt({ payload: payload!, decision: 'deny', operationId: 'op' })).toBe(
      'needs-phone'
    )
  })
})
