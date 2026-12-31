// @vitest-environment happy-dom
import { createElement } from 'react'
import { act, render } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import {
  KEPT_CLAUDE_CREATE,
  resumeAccountErrors
} from '#shared/terminal/pty/lifecycle/pane-attach-only-view'
import { useAppStore } from '@/store/index'
import { TerminalPaneAccountLine } from './TerminalPaneAccountLine'

const recovery = vi.hoisted((): { starts: unknown[] } => ({ starts: [] }))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', async (original) => ({
  ...(await original<object>()),
  callRuntimeRpc: async (_target: unknown, method: string, input: unknown) => {
    if (method === 'accounts.keptChat') {
      return { state: 'signed_in', accountId: 'a', conversationId: 'conversation' }
    }
    recovery.starts.push(input)
    throw new Error(resumeAccountErrors.cannot_check)
  }
}))
vi.mock('@/runtime/hosts/capabilities/local-runtime-capabilities', async (original) => ({
  ...(await original<object>()),
  readLocalRuntimeCapabilities: () => [KEPT_CLAUDE_CREATE]
}))
it('does not start a signed-in conversation again after the host refuses to verify it', async () => {
  const paneKey = 'tab-1:11111111-1111-4111-8111-111111111111'
  const failed = (reason: string) =>
    useAppStore.setState({
      terminalPaneStartsByPaneKey: { [paneKey]: { status: 'failed', reason } }
    })
  failed(resumeAccountErrors.signed_out)
  const line = render(
    createElement(TerminalPaneAccountLine, { paneKey, worktreeId: 'w', visible: true })
  )
  try {
    await act(async () => {})
    expect(recovery.starts).toHaveLength(1)
    act(() =>
      useAppStore.setState({ terminalPaneStartsByPaneKey: { [paneKey]: { status: 'starting' } } })
    )
    await act(async () => failed(resumeAccountErrors.cannot_check))
    expect(recovery.starts).toHaveLength(1)
  } finally {
    line.unmount()
    useAppStore.setState({ terminalPaneStartsByPaneKey: {} })
  }
})
