// @vitest-environment happy-dom
import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { resetAgentCommand, useNativeChatCommandReset } from './native-chat-command-reset'
import { replaceRuntimeEnvironmentRevisions } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'

const mocks = vi.hoisted(() => ({
  write: vi.fn(async (_updates: unknown) => {}),
  rpc: vi.fn(async (..._args: unknown[]): Promise<unknown> => ({ settings: {} })),
  capability: vi.fn(async (_environmentId?: unknown, _capability?: unknown) => true),
  success: vi.fn(),
  error: vi.fn()
}))

vi.mock('@/store/index', () => ({
  useAppStore: {
    getState: () => ({
      settings: { agentCmdOverrides: { claude: 'cc', codex: 'custom-codex' } },
      updateSettingsOrThrow: mocks.write
    })
  }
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

describe('resetting the chat host Command', () => {
  it('requires an acknowledged local write and leaves other agents alone', async () => {
    await resetAgentCommand({ kind: 'local' }, 'claude')
    expect(mocks.write).toHaveBeenCalledWith({ agentCmdOverrides: { codex: 'custom-codex' } })
    mocks.write.mockRejectedValueOnce(new Error('disk full'))
    const { result } = renderHook(() =>
      useNativeChatCommandReset({ agent: 'claude', target: { kind: 'local' } })
    )
    act(() => result.current?.run())
    await waitFor(() => {
      expect(mocks.error).toHaveBeenCalled()
      expect(result.current?.busy).toBe(false)
    })
    expect(mocks.success).not.toHaveBeenCalled()
    expect(result.current?.busy).toBe(false)
  })

  it('reports a local reset only after persistence acknowledges it', async () => {
    const acknowledged = Promise.withResolvers<void>()
    mocks.write.mockReturnValueOnce(acknowledged.promise)
    let refreshed = false
    const { result } = renderHook(() =>
      useNativeChatCommandReset({
        agent: 'claude',
        target: { kind: 'local' },
        onCommandReset: () => {
          refreshed = true
        }
      })
    )
    act(() => result.current?.run())
    expect(result.current?.busy).toBe(true)
    expect(mocks.success).not.toHaveBeenCalled()
    expect(refreshed).toBe(false)
    acknowledged.resolve()
    await waitFor(() => {
      expect(mocks.success).toHaveBeenCalled()
      expect(result.current?.busy).toBe(false)
      expect(refreshed).toBe(true)
    })
  })

  it('never mutates a replacement pairing after the capability preflight', async () => {
    replaceRuntimeEnvironmentRevisions([{ id: 'host', createdAt: 1, pairingRevision: 1 }])
    const capability = Promise.withResolvers<boolean>()
    mocks.capability.mockReturnValueOnce(capability.promise)
    const reset = resetAgentCommand({ kind: 'environment', environmentId: 'host' }, 'claude', 1)
    const outcome = expect(reset).rejects.toThrow('pairing changed')
    replaceRuntimeEnvironmentRevisions([{ id: 'host', createdAt: 1, pairingRevision: 2 }])
    capability.resolve(true)
    await outcome
    expect(mocks.rpc).not.toHaveBeenCalled()
  })

  it('keeps the chat pairing when the reset is retried after replacement', async () => {
    replaceRuntimeEnvironmentRevisions([{ id: 'host', createdAt: 1, pairingRevision: 1 }])
    const { result, rerender } = renderHook(() =>
      useNativeChatCommandReset({
        agent: 'claude',
        target: { kind: 'environment', environmentId: 'host' }
      })
    )
    replaceRuntimeEnvironmentRevisions([{ id: 'host', createdAt: 1, pairingRevision: 2 }])
    rerender()
    act(() => result.current?.run())
    await waitFor(() => expect(mocks.error).toHaveBeenCalled())
    expect(mocks.rpc).not.toHaveBeenCalled()
    expect(mocks.success).not.toHaveBeenCalled()
  })

  it('holds the first pairing a press sees when the chat opened before its pairing loaded', async () => {
    const { result } = renderHook(() =>
      useNativeChatCommandReset({
        agent: 'claude',
        target: { kind: 'environment', environmentId: 'host' }
      })
    )
    replaceRuntimeEnvironmentRevisions([{ id: 'host', createdAt: 1, pairingRevision: 1 }])
    act(() => result.current?.run())
    await waitFor(() => expect(mocks.success).toHaveBeenCalledTimes(1))
    expect(mocks.rpc).toHaveBeenCalledTimes(1)
    replaceRuntimeEnvironmentRevisions([{ id: 'host', createdAt: 1, pairingRevision: 2 }])
    act(() => result.current?.run())
    await waitFor(() => expect(mocks.error).toHaveBeenCalled())
    expect(mocks.rpc).toHaveBeenCalledTimes(1)
  })

  it('never resets a pairing that loaded and was replaced before the chat showed it', async () => {
    const { result } = renderHook(() =>
      useNativeChatCommandReset({
        agent: 'claude',
        target: { kind: 'environment', environmentId: 'host' }
      })
    )
    // The failure came from pairing 1; pairing 2 is another machine under the same id.
    replaceRuntimeEnvironmentRevisions([{ id: 'host', createdAt: 1, pairingRevision: 1 }])
    replaceRuntimeEnvironmentRevisions([{ id: 'host', createdAt: 1, pairingRevision: 2 }])
    act(() => result.current?.run('failure-1', 'cc'))
    await waitFor(() => expect(mocks.error).toHaveBeenCalled())
    expect(mocks.rpc).not.toHaveBeenCalled()
  })
})

describe('resetting only the Command that failed', () => {
  it('leaves a newer local Command alone', async () => {
    expect(await resetAgentCommand({ kind: 'local' }, 'claude', undefined, 'old-cc')).toBe(
      'changed'
    )
    expect(mocks.write).not.toHaveBeenCalled()
    expect(await resetAgentCommand({ kind: 'local' }, 'claude', undefined, 'cc')).toBe('reset')
    expect(mocks.write).toHaveBeenCalledWith({ agentCmdOverrides: { codex: 'custom-codex' } })
  })

  it('asks a paired host to clear it only while it is still the failed one', async () => {
    replaceRuntimeEnvironmentRevisions([{ id: 'host', createdAt: 1, pairingRevision: 1 }])
    mocks.rpc.mockResolvedValueOnce({ settings: { agentCmdOverrides: { claude: 'newer' } } })
    const target = { kind: 'environment' as const, environmentId: 'host' }
    expect(await resetAgentCommand(target, 'claude', 1, 'cc')).toBe('changed')
    expect(mocks.rpc).toHaveBeenCalledWith(
      target,
      'settings.mutateAgentLaunch',
      { type: 'command', agent: 'claude', value: '', expected: 'cc' },
      expect.anything()
    )
  })

  it('compares first on a host that cannot compare, and writes nothing when it changed', async () => {
    replaceRuntimeEnvironmentRevisions([{ id: 'host', createdAt: 1, pairingRevision: 1 }])
    mocks.capability.mockImplementation(
      async (_environmentId?: unknown, capability?: unknown) =>
        capability !== 'settings.agent-launch.command-compare.v1'
    )
    mocks.rpc.mockResolvedValueOnce({ settings: { agentCmdOverrides: { claude: 'newer' } } })
    const target = { kind: 'environment' as const, environmentId: 'host' }
    expect(await resetAgentCommand(target, 'claude', 1, 'cc')).toBe('changed')
    expect(mocks.rpc).toHaveBeenCalledTimes(1)
    expect(mocks.rpc).toHaveBeenCalledWith(
      target,
      'settings.getAgentLaunch',
      undefined,
      expect.anything()
    )
  })
})
