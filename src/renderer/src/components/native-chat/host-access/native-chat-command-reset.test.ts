// @vitest-environment happy-dom
import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  commandResetAction,
  isCommandResetFor,
  resetAgentCommand,
  useNativeChatCommandReset
} from './native-chat-command-reset'
import { replaceRuntimeEnvironmentRevisions } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(async (..._args: unknown[]): Promise<unknown> => ({
    settings: { agentCmdOverrides: {} }
  })),
  capability: vi.fn(async (_environmentId?: unknown, _capability?: unknown) => true),
  success: vi.fn(),
  error: vi.fn()
}))

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: mocks.rpc }))
vi.mock('@/runtime/rpc/compatibility/runtime-capability-proof', () => ({
  runtimeEnvironmentSupportsCapability: mocks.capability
}))
vi.mock('sonner', () => ({ toast: { success: mocks.success, error: mocks.error } }))

afterEach(() => {
  replaceRuntimeEnvironmentRevisions([])
  vi.clearAllMocks()
  mocks.capability.mockImplementation(async () => true)
})

const FINGERPRINT = 'k3y-Id.Ab3-dE4_fG5hI6jK7lM8nO'
const host = { kind: 'environment' as const, environmentId: 'host' }

describe('resetting only the Command that failed', () => {
  it("writes this app's settings through its durable host write, comparing the fingerprint", async () => {
    expect(await resetAgentCommand({ kind: 'local' }, 'claude', undefined, FINGERPRINT)).toBe(
      'reset'
    )
    expect(mocks.rpc).toHaveBeenCalledWith({ kind: 'local' }, 'settings.mutateAgentLaunch', {
      type: 'command',
      agent: 'claude',
      value: '',
      expectedFingerprint: FINGERPRINT
    })
  })

  it('reports a newer Command the host left alone', async () => {
    replaceRuntimeEnvironmentRevisions([{ id: 'host', createdAt: 1, pairingRevision: 1 }])
    mocks.rpc.mockResolvedValueOnce({ settings: { agentCmdOverrides: { claude: 'newer' } } })
    expect(await resetAgentCommand(host, 'claude', 1, FINGERPRINT)).toBe('changed')
    expect(mocks.rpc).toHaveBeenCalledWith(
      host,
      'settings.mutateAgentLaunch',
      { type: 'command', agent: 'claude', value: '', expectedFingerprint: FINGERPRINT },
      expect.anything()
    )
  })

  it('refuses on a host that cannot compare, rather than clear a Command saved since', async () => {
    replaceRuntimeEnvironmentRevisions([{ id: 'host', createdAt: 1, pairingRevision: 1 }])
    mocks.capability.mockImplementation(
      async (_environmentId?: unknown, capability?: unknown) =>
        capability !== 'settings.agent-launch.command-compare.v1'
    )
    await expect(resetAgentCommand(host, 'claude', 1, FINGERPRINT)).rejects.toThrow(
      'agent_command_fingerprint_unverifiable'
    )
    expect(mocks.rpc).not.toHaveBeenCalled()
  })

  it('never resets without the failure naming its Command', async () => {
    const { result } = renderHook(() =>
      useNativeChatCommandReset({ agent: 'claude', target: { kind: 'local' } })
    )
    act(() => result.current?.run('failure-1'))
    expect(mocks.rpc).not.toHaveBeenCalled()
    expect(commandResetAction(result.current, undefined, 'failure-1')).toBeNull()
  })
})

describe("binding a chat's reset to the pairing its failure came from", () => {
  it('fences the reset to the pairing that loaded first, though another replaced it before the press', async () => {
    const { result } = renderHook(() =>
      useNativeChatCommandReset({ agent: 'claude', target: host })
    )
    // The failure came from pairing 1; pairing 2 is another machine under the same id.
    replaceRuntimeEnvironmentRevisions([{ id: 'host', createdAt: 1, pairingRevision: 1 }])
    replaceRuntimeEnvironmentRevisions([{ id: 'host', createdAt: 1, pairingRevision: 2 }])
    act(() => result.current?.run('failure-1', FINGERPRINT))
    // The host transport refuses a request fenced to a pairing it no longer has.
    await waitFor(() =>
      expect(mocks.rpc).toHaveBeenCalledWith(
        host,
        'settings.mutateAgentLaunch',
        expect.anything(),
        expect.objectContaining({ expectedEnvironmentPairingRevision: 1 })
      )
    )
  })

  it('offers its retry for that failure only once the host acknowledged the reset', async () => {
    replaceRuntimeEnvironmentRevisions([{ id: 'host', createdAt: 1, pairingRevision: 1 }])
    const acknowledged = Promise.withResolvers<unknown>()
    mocks.rpc.mockReturnValueOnce(acknowledged.promise)
    const { result } = renderHook(() =>
      useNativeChatCommandReset({ agent: 'claude', target: host })
    )
    act(() => result.current?.run('failure-1', FINGERPRINT))
    expect(isCommandResetFor(result.current, 'failure-1')).toBe(false)
    acknowledged.resolve({ settings: { agentCmdOverrides: {} } })
    await waitFor(() => expect(isCommandResetFor(result.current, 'failure-1')).toBe(true))
    expect(isCommandResetFor(result.current, 'failure-2')).toBe(false)
    expect(mocks.success).toHaveBeenCalledOnce()
  })
})
