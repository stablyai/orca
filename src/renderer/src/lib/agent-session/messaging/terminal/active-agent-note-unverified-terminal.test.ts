import { afterEach, expect, it, vi } from 'vitest'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { getTerminalAgentSendReadiness } from './active-agent-terminal-send-readiness'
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

const target = { kind: 'environment', environmentId: 'test-host' } as const
const readiness = () =>
  getTerminalAgentSendReadiness(target, 'term_agent', { allowLegacyFallback: false })

it('an observed non-shell can become a verified agent on the guarded paste before its title cache catches up', async () => {
  const negative = {
    agentStatus: { isRunningAgent: false, status: null, presenceEvidence: 'unverified' }
  }
  vi.mocked(callRuntimeRpc)
    .mockResolvedValueOnce(negative)
    .mockResolvedValueOnce(negative)
    .mockResolvedValueOnce({ send: { accepted: true, bytesWritten: 6 } })
  await expect(readiness()).resolves.toMatchObject({
    status: 'status-unavailable',
    supportsGuardedSend: true
  })
  await expect(
    sendPromptWithGuardedPasteAndEnter(target, 'term_agent', 'review', {
      allowLegacyFallback: false,
      submit: false
    })
  ).resolves.toEqual({ status: 'sent' })
  expect(vi.mocked(callRuntimeRpc).mock.calls.at(-1)?.slice(1, 3)).toMatchObject([
    'terminal.send',
    { requireAgentStatus: 'sendable' }
  ])
})

it('an older host that ignored the evidence request cannot turn its negative into a verified shell or receive a paste', async () => {
  const legacy = { agentStatus: { isRunningAgent: false, status: null } }
  vi.mocked(callRuntimeRpc)
    .mockResolvedValueOnce(legacy)
    .mockResolvedValueOnce(legacy)
    .mockRejectedValue(new Error('Unexpected legacy write'))
  await expect(readiness()).resolves.toMatchObject({
    status: 'status-unavailable',
    supportsGuardedSend: false
  })
  await expect(send()).resolves.toEqual({
    status: 'status-unavailable',
    code: 'status-unavailable'
  })
})

it('a host which still cannot verify the agent at the guarded paste writes or submits nothing', async () => {
  vi.mocked(callRuntimeRpc)
    .mockResolvedValueOnce({
      agentStatus: { isRunningAgent: false, status: null, presenceEvidence: 'unverified' }
    })
    .mockResolvedValueOnce({
      send: { accepted: false, bytesWritten: 0, refusedReason: 'status-unavailable' }
    })
    .mockRejectedValue(new Error('Unexpected terminal submit'))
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

it('a legacy isRunningAgent fallback cannot verify a shell but still recognizes a positive report', async () => {
  const missing = new RuntimeRpcCallError({
    id: 'status',
    ok: false,
    error: { code: 'method_not_found', message: 'missing method' }
  })
  vi.mocked(callRuntimeRpc)
    .mockRejectedValueOnce(missing)
    .mockResolvedValueOnce({ isRunningAgent: false })
    .mockRejectedValueOnce(missing)
    .mockResolvedValueOnce({ isRunningAgent: true })
  const legacyReadiness = () =>
    getTerminalAgentSendReadiness(target, 'term_agent', { allowLegacyFallback: true })
  await expect(legacyReadiness()).resolves.toMatchObject({
    status: 'status-unavailable',
    supportsGuardedSend: false
  })
  await expect(legacyReadiness()).resolves.toMatchObject({
    status: 'sendable',
    supportsGuardedSend: false
  })
})
