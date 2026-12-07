// @vitest-environment happy-dom
import { act, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'

const startMcpServerSignInMock = vi.fn()
const waitMcpServerSignInMock = vi.fn()
const cancelMcpServerSignInMock = vi.fn()
const finishMcpServerSignInMock = vi.fn()

vi.mock('@/runtime/mcp-servers/mcp-servers-client', () => ({
  startMcpServerSignIn: (...args: unknown[]) => startMcpServerSignInMock(...args),
  waitMcpServerSignIn: (...args: unknown[]) => waitMcpServerSignInMock(...args),
  cancelMcpServerSignIn: (...args: unknown[]) => cancelMcpServerSignInMock(...args),
  finishMcpServerSignIn: (...args: unknown[]) => finishMcpServerSignInMock(...args)
}))

vi.mock('@/components/bots/bot-tool-sign-in-state', () => ({
  openBotToolSignInPage: vi.fn()
}))

vi.mock('@/app-shell/chrome/desktop-window-chrome', () => ({
  isPairedWebClientWindow: () => false
}))

import { McpServerSignInDialog } from './McpServerSignInDialog'

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  vi.useRealTimers()
  vi.clearAllMocks()
})

describe('McpServerSignInDialog', () => {
  it('fast-fails without 2s polling when an older host rejects wait with mcp_servers_off', async () => {
    startMcpServerSignInMock.mockResolvedValue({
      flowId: 'flow-1',
      state: 'waiting',
      revision: 1,
      authorizationUrl: 'https://auth.example.com/authorize',
      expiresAt: Date.now() + 5 * 60_000
    })
    waitMcpServerSignInMock.mockRejectedValue(
      new RuntimeRpcCallError({
        id: 'req-1',
        ok: false,
        error: {
          code: 'mcp_servers_off',
          message: 'MCP servers are turned off on this host.'
        }
      })
    )

    render(
      <McpServerSignInDialog
        target={{ kind: 'environment', environmentId: 'env-old' }}
        hostName="Remote Host"
        server={{ id: 'srv-1', name: 'linear', detail: 'https://mcp.linear.app/mcp' }}
        onClose={vi.fn()}
      />
    )

    await act(async () => {
      await Promise.resolve()
      await Promise.resolve()
    })

    expect(waitMcpServerSignInMock).toHaveBeenCalledTimes(1)
    expect(screen.getByText('MCP servers are turned off on this host.')).toBeTruthy()

    await act(async () => {
      vi.advanceTimersByTime(10_000)
      await Promise.resolve()
    })
    expect(waitMcpServerSignInMock).toHaveBeenCalledTimes(1)
  })
})
