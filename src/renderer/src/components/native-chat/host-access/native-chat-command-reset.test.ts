// @vitest-environment happy-dom
import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { resetAgentCommand, useNativeChatCommandReset } from './native-chat-command-reset'
import { replaceRuntimeEnvironmentRevisions } from '@/runtime/rpc/environment-revisions/runtime-environment-revision'

const mocks = vi.hoisted(() => ({
  write: vi.fn(async (_updates: unknown) => {}),
  rpc: vi.fn(async () => ({ settings: {} })),
  capability: vi.fn(async () => true),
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
})
