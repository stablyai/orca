// @vitest-environment happy-dom

import '@testing-library/jest-dom/vitest'
import { useState } from 'react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import type { DashboardCard } from '#shared/agent-status/presentation/dashboard-snapshot'
import { useAppStore } from '@/store'
import { AgentTerminalDialog } from './AgentTerminalDialog'

vi.mock('./AgentTerminalPreview', () => ({
  AgentTerminalPreview: () => <div data-agent-terminal-preview data-testid="preview" />
}))

function card(overrides: Partial<DashboardCard> = {}): DashboardCard {
  return {
    paneKey: 'tab1:leaf1',
    ptyId: 'pty-1',
    agentType: 'claude',
    bucket: 'working',
    dotState: 'working',
    task: 'task',
    repoId: 'r1',
    worktreeId: 'w1',
    tabId: 'tab1',
    leafId: 'leaf1',
    repoName: 'Repo',
    worktreeName: 'wt',
    startedAt: 0,
    finishedAt: null,
    stateChangedAt: 0,
    unseen: false,
    ...overrides
  }
}

afterEach(() => {
  cleanup()
  useAppStore.setState({ keybindings: {} })
})

describe('AgentTerminalDialog close shortcut', () => {
  it('closes the preview with its custom terminal shortcut', () => {
    useAppStore.setState({
      keybindings: { 'dashboard.closeTerminal': ['Mod+Alt+B'] }
    })
    function Host() {
      const [open, setOpen] = useState(true)
      return open ? (
        <AgentTerminalDialog card={card()} onOpenChange={setOpen} onReveal={() => {}} />
      ) : (
        <p>Agents board</p>
      )
    }
    render(<Host />)

    fireEvent.keyDown(screen.getByTestId('preview'), {
      key: 'b',
      code: 'KeyB',
      ctrlKey: true,
      altKey: true
    })

    expect(screen.getByText('Agents board')).toBeInTheDocument()
    expect(screen.queryByTestId('preview')).not.toBeInTheDocument()
  })

  it('closes the preview with a double-tap modifier shortcut', () => {
    useAppStore.setState({
      keybindings: { 'dashboard.closeTerminal': ['DoubleTap+Ctrl'] }
    })
    function Host() {
      const [open, setOpen] = useState(true)
      return open ? (
        <AgentTerminalDialog card={card()} onOpenChange={setOpen} onReveal={() => {}} />
      ) : (
        <p>Agents board</p>
      )
    }
    render(<Host />)
    const preview = screen.getByTestId('preview')
    const firstTap = { key: 'Control', code: 'ControlLeft', ctrlKey: true }

    fireEvent.keyDown(preview, firstTap)
    fireEvent.keyUp(preview, firstTap)
    fireEvent.keyDown(preview, firstTap)

    expect(screen.getByText('Agents board')).toBeInTheDocument()
    expect(screen.queryByTestId('preview')).not.toBeInTheDocument()
  })
})
