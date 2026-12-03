import { afterEach, expect, it, vi } from 'vitest'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { sendPromptWithGuardedPasteAndEnter } from './active-agent-note-send-delivery'

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: vi.fn() }))
afterEach(() => vi.resetAllMocks())

const send = () =>
  sendPromptWithGuardedPasteAndEnter(
    { kind: 'environment', environmentId: 'test-host' },
    'term_agent',
    'review',
    { allowLegacyFallback: false }
  )

it('leaves the terminal untouched when the paired host cannot verify the foreground', async () => {
  vi.mocked(callRuntimeRpc)
    .mockResolvedValueOnce({
      agentStatus: { isRunningAgent: false, status: null, presenceUnavailable: true }
    })
    .mockRejectedValue(new Error('Unexpected terminal write'))
  await expect(send()).resolves.toEqual({
    status: 'status-unavailable',
    code: 'status-unavailable'
  })
})

it('does not submit after the paste guard loses foreground evidence', async () => {
  vi.mocked(callRuntimeRpc)
    .mockResolvedValueOnce({ agentStatus: { isRunningAgent: true, status: null } })
    .mockResolvedValueOnce({
      send: { accepted: false, bytesWritten: 0, refusedReason: 'status-unavailable' }
    })
    .mockRejectedValue(new Error('Unexpected terminal submit'))
  await expect(send()).resolves.toEqual({
    status: 'status-unavailable',
    code: 'status-unavailable'
  })
})
