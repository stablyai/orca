// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  ConfirmationDialogContext,
  type ConfirmationDialogContextValue
} from '@/components/dismiss/confirmation/confirmation-dialog-context'
import {
  ALL_MCP_SERVER_WORKSPACES,
  type McpAgentFiles
} from '../../../../../shared/mcp-servers/mcp-servers'
import type { McpServerView } from '@/runtime/mcp-servers/mcp-servers-client'
import { McpServerAgentsGroup } from './McpServerAgentsGroup'

const { allowAgentFileMock, setServerAgentMock, showChangeToastMock } = vi.hoisted(() => ({
  allowAgentFileMock: vi.fn(),
  setServerAgentMock: vi.fn(),
  showChangeToastMock: vi.fn()
}))

vi.mock('@/runtime/mcp-servers/mcp-servers-client', () => ({
  allowMcpAgentFile: (...args: unknown[]) => allowAgentFileMock(...args),
  setMcpServerAgent: (...args: unknown[]) => setServerAgentMock(...args)
}))

vi.mock('./mcp-server-change-toast', () => ({
  showMcpServerChangeToast: (...args: unknown[]) => showChangeToastMock(...args)
}))

const TARGET = { kind: 'local' } as const

const SERVER: McpServerView = {
  id: 'plugin-linear-1',
  name: 'linear',
  detail: 'https://mcp.linear.app/mcp',
  transport: 'http',
  remote: false,
  agentsOff: [],
  workspaces: ALL_MCP_SERVER_WORKSPACES,
  sharedProcess: false,
  plugin: { key: 'example-plugin', name: 'Example Plugin' }
}

const NO_FILES: McpAgentFiles = { grok: false, cursor: false, droid: false, antigravity: false }

beforeEach(() => {
  allowAgentFileMock.mockReset().mockResolvedValue({ ...NO_FILES, antigravity: true })
  setServerAgentMock.mockReset().mockResolvedValue(SERVER)
  showChangeToastMock.mockReset().mockResolvedValue(undefined)
})

afterEach(() => {
  cleanup()
})

describe('McpServerAgentsGroup', () => {
  it('shows unconsented file agents as off and prompts on click', async () => {
    const confirm = vi.fn<ConfirmationDialogContextValue>().mockResolvedValue(true)

    render(
      <ConfirmationDialogContext.Provider value={confirm}>
        <McpServerAgentsGroup
          target={TARGET}
          server={SERVER}
          agents={['claude', 'antigravity']}
          agentFiles={NO_FILES}
          agentProblems={undefined}
        />
      </ConfirmationDialogContext.Provider>
    )

    const claudeSwitch = screen.getByRole('switch', { name: 'Claude' })
    const antigravitySwitch = screen.getByRole('switch', { name: 'Antigravity' })
    expect(claudeSwitch.getAttribute('aria-checked')).toBe('true')
    expect(antigravitySwitch.getAttribute('aria-checked')).toBe('false')
    expect(screen.getByRole('button', { name: 'Turn all on' }).textContent).toBe('Turn all on')

    fireEvent.click(antigravitySwitch)

    await waitFor(() => {
      expect(setServerAgentMock).toHaveBeenCalledWith(TARGET, SERVER.id, 'antigravity', true)
    })
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(allowAgentFileMock).toHaveBeenCalledWith(TARGET, 'antigravity', true)
  })

  it('leaves an unconsented file agent off when consent is cancelled', async () => {
    const confirm = vi.fn<ConfirmationDialogContextValue>().mockResolvedValue(false)

    render(
      <ConfirmationDialogContext.Provider value={confirm}>
        <McpServerAgentsGroup
          target={TARGET}
          server={SERVER}
          agents={['claude', 'antigravity']}
          agentFiles={NO_FILES}
          agentProblems={undefined}
        />
      </ConfirmationDialogContext.Provider>
    )

    const antigravitySwitch = screen.getByRole('switch', { name: 'Antigravity' })
    expect(antigravitySwitch.getAttribute('aria-checked')).toBe('false')

    fireEvent.click(antigravitySwitch)

    await waitFor(() => {
      expect(confirm).toHaveBeenCalledTimes(1)
    })
    await waitFor(() => {
      expect(antigravitySwitch.hasAttribute('disabled')).toBe(false)
    })
    expect(antigravitySwitch.getAttribute('aria-checked')).toBe('false')
    expect(allowAgentFileMock).not.toHaveBeenCalled()
    expect(setServerAgentMock).not.toHaveBeenCalled()
  })

  it('prompts only unconsented file agents on Turn all on', async () => {
    const confirm = vi.fn<ConfirmationDialogContextValue>().mockResolvedValue(true)

    render(
      <ConfirmationDialogContext.Provider value={confirm}>
        <McpServerAgentsGroup
          target={TARGET}
          server={SERVER}
          agents={['claude', 'antigravity']}
          agentFiles={NO_FILES}
          agentProblems={undefined}
        />
      </ConfirmationDialogContext.Provider>
    )

    fireEvent.click(screen.getByRole('button', { name: 'Turn all on' }))

    await waitFor(() => {
      expect(setServerAgentMock).toHaveBeenCalledWith(TARGET, SERVER.id, 'antigravity', true)
    })
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(allowAgentFileMock).toHaveBeenCalledWith(TARGET, 'antigravity', true)
    expect(setServerAgentMock).toHaveBeenCalledTimes(1)
  })
})
