// @vitest-environment happy-dom
import { act, renderHook, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  useNativeChatCommandReset,
  type NativeChatCommandReset
} from '../../host-access/native-chat-command-reset'
import type { StructuredLaunchFailure } from '@/lib/agent-session/launch/structured-agent-session-launch-failure'
import { structuredSessionNotices } from './native-chat-structured-session-notices'

const mocks = vi.hoisted(() => ({
  write: vi.fn(async (..._args: unknown[]): Promise<unknown> => ({
    settings: { agentCmdOverrides: {} }
  })),
  retry: vi.fn(),
  success: vi.fn(),
  error: vi.fn()
}))

// This app's own settings write, through its local runtime.
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: mocks.write }))
vi.mock('sonner', () => ({ toast: { success: mocks.success, error: mocks.error } }))

afterEach(() => {
  vi.clearAllMocks()
})

const exited = (): StructuredLaunchFailure => ({
  kind: 'refused',
  code: 'agent_session_operation_invalid',
  details: {
    reason: 'agentCommandNotRunnable',
    commandFingerprint: 'k3y-Id.Ab3-dE4_fG5hI6jK7lM8nO'
  }
})

// The composer's launch notice exactly as the pane builds it, with the chat host's real reset hook.
function launchNotice(reset: NativeChatCommandReset | null, failure: StructuredLaunchFailure) {
  return structuredSessionNotices({
    launch: { lifecycle: 'failed', failure, retry: mocks.retry },
    agentLabel: 'Claude',
    sessionError: null,
    composerError: null,
    setup: { signIn: null, install: null, resetCommand: reset }
  }).find((notice) => notice.key === 'launch')
}

function renderReset() {
  return renderHook(() => useNativeChatCommandReset({ agent: 'claude', target: { kind: 'local' } }))
}

describe('the failed launch notice after its Command setting stopped the start', () => {
  it('offers Retry for that launch only once the host acknowledged the reset', async () => {
    const failure = exited()
    const acknowledged = Promise.withResolvers<unknown>()
    mocks.write.mockReturnValueOnce(acknowledged.promise)
    const { result } = renderReset()
    expect(launchNotice(result.current, failure)?.action).toMatchObject({
      label: 'Use default command',
      disabled: false
    })
    act(() => launchNotice(result.current, failure)?.action?.onClick())
    // The reset itself never retries: the pending write keeps the reset button, busy.
    expect(mocks.write).toHaveBeenCalledWith({ kind: 'local' }, 'settings.mutateAgentLaunch', {
      type: 'command',
      agent: 'claude',
      value: '',
      expectedFingerprint: 'k3y-Id.Ab3-dE4_fG5hI6jK7lM8nO'
    })
    expect(launchNotice(result.current, failure)?.action).toMatchObject({
      label: 'Use default command',
      disabled: true
    })
    await act(async () => acknowledged.resolve({ settings: { agentCmdOverrides: {} } }))
    await waitFor(() => expect(launchNotice(result.current, failure)?.action?.label).toBe('Retry'))
    expect(mocks.retry).not.toHaveBeenCalled()
    launchNotice(result.current, failure)?.action?.onClick()
    expect(mocks.retry).toHaveBeenCalledOnce()
    // A later failed start is its own failure: it offers the reset again.
    expect(launchNotice(result.current, exited())?.action?.label).toBe('Use default command')
  })

  it('keeps Use default command and offers no Retry when the reset write fails', async () => {
    const failure = exited()
    mocks.write.mockRejectedValueOnce(new Error('disk full'))
    const { result } = renderReset()
    act(() => launchNotice(result.current, failure)?.action?.onClick())
    await waitFor(() => {
      expect(mocks.error).toHaveBeenCalled()
      expect(result.current?.busy).toBe(false)
    })
    expect(launchNotice(result.current, failure)?.action).toMatchObject({
      label: 'Use default command',
      disabled: false
    })
    expect(mocks.success).not.toHaveBeenCalled()
    expect(mocks.retry).not.toHaveBeenCalled()
  })
})
