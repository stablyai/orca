// @vitest-environment happy-dom
import { useMemo } from 'react'
import { cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { NativeChatSetupButton } from './NativeChatSetupButton'
import {
  nativeChatSetupAction,
  NativeChatHostSetupContext,
  type NativeChatHostSetup
} from './native-chat-host-setup'
import { useNativeChatCommandReset } from './native-chat-command-reset'

const mocks = vi.hoisted(() => ({
  rpc: vi.fn(async (..._args: unknown[]): Promise<unknown> => ({
    settings: { agentCmdOverrides: {} }
  })),
  success: vi.fn(),
  error: vi.fn()
}))

// This app's own settings write, through its local runtime.
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: mocks.rpc }))
vi.mock('sonner', () => ({ toast: { success: mocks.success, error: mocks.error } }))

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

const FINGERPRINT = 'k3y-Id.Ab3-dE4_fG5hI6jK7lM8nO'

/** Transcript rows as a chat draws them: each its own failure line, under the chat's setup. */
function Rows({ rows }: { rows: { id: string; commandFingerprint?: string }[] }) {
  const resetCommand = useNativeChatCommandReset({ agent: 'claude', target: { kind: 'local' } })
  const setup = useMemo<NativeChatHostSetup>(
    () => ({ signIn: null, install: null, resetCommand }),
    [resetCommand]
  )
  return (
    <NativeChatHostSetupContext.Provider value={setup}>
      {rows.map((row) => (
        <div key={row.id} data-testid={row.id}>
          <NativeChatSetupButton
            fact={{ kind: 'agentCommandNotRunnable', commandFingerprint: row.commandFingerprint }}
            rowId={row.id}
          />
        </div>
      ))}
    </NativeChatHostSetupContext.Provider>
  )
}

const buttonIn = (row: string) => screen.getByTestId(row).querySelector('button')

describe("a transcript row's Command reset", () => {
  it('is not offered again once the host acknowledged that row, and other rows keep theirs', async () => {
    render(
      <Rows
        rows={[
          { id: 'row-a', commandFingerprint: FINGERPRINT },
          { id: 'row-b', commandFingerprint: FINGERPRINT }
        ]}
      />
    )
    expect(buttonIn('row-a')?.textContent).toBe('Use default command')
    fireEvent.click(buttonIn('row-a')!)
    await waitFor(() => expect(mocks.success).toHaveBeenCalledOnce())
    await waitFor(() => expect(buttonIn('row-a')).toBeNull())
    expect(buttonIn('row-b')?.textContent).toBe('Use default command')
    expect(mocks.rpc).toHaveBeenCalledOnce()
  })

  it('offers Settings, never a reset, for a failure that does not name its Command', () => {
    render(<Rows rows={[{ id: 'legacy' }]} />)
    expect(buttonIn('legacy')?.textContent).toBe('Open Settings')
    expect(mocks.rpc).not.toHaveBeenCalled()
  })

  it('offers Settings for a notice shown before any start, which names no failure', () => {
    const { result } = renderHook(() =>
      useNativeChatCommandReset({ agent: 'claude', target: { kind: 'local' } })
    )
    const setup = { signIn: null, install: null, resetCommand: result.current }
    expect(nativeChatSetupAction('agentCommandNotRunnable', setup)?.label).toBe('Open Settings')
  })
})
