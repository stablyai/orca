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

describe('AgentTerminalDialog worktree shortcut', () => {
  it('opens the displayed agent worktree with its custom terminal shortcut', () => {
    useAppStore.setState({
      keybindings: { 'dashboard.openWorktree': ['Mod+Alt+O'] }
    })
    function Host() {
      const [open, setOpen] = useState(true)
      const [revealedWorktree, setRevealedWorktree] = useState<string | null>(null)
      return (
        <>
          {revealedWorktree ? <p>Revealed {revealedWorktree}</p> : null}
          <AgentTerminalDialog
            card={open ? card() : null}
            onOpenChange={setOpen}
            onReveal={(args) => setRevealedWorktree(args.worktreeId)}
          />
        </>
      )
    }
    render(<Host />)

    fireEvent.keyDown(screen.getByTestId('preview'), {
      key: 'o',
      code: 'KeyO',
      ctrlKey: true,
      altKey: true
    })

    expect(screen.getByText('Revealed w1')).toBeInTheDocument()
    expect(screen.queryByTestId('preview')).not.toBeInTheDocument()
  })

  it('opens the displayed agent worktree when its card refreshes between double taps', () => {
    useAppStore.setState({
      keybindings: { 'dashboard.openWorktree': ['DoubleTap+Ctrl'] }
    })
    function Host() {
      const [open, setOpen] = useState(true)
      const [currentCard, setCurrentCard] = useState(card)
      const [revealedWorktree, setRevealedWorktree] = useState<string | null>(null)
      return (
        <>
          {revealedWorktree ? <p>Revealed {revealedWorktree}</p> : null}
          <button
            data-testid="refresh-card"
            onClick={() => setCurrentCard((current) => ({ ...current, stateChangedAt: 1 }))}
          >
            Refresh card
          </button>
          <AgentTerminalDialog
            card={open ? currentCard : null}
            onOpenChange={setOpen}
            onReveal={(args) => setRevealedWorktree(args.worktreeId)}
          />
        </>
      )
    }
    render(<Host />)
    const preview = screen.getByTestId('preview')
    const tap = { key: 'Control', code: 'ControlLeft', ctrlKey: true }

    fireEvent.keyDown(preview, tap)
    fireEvent.keyUp(preview, tap)
    fireEvent.click(screen.getByTestId('refresh-card'))
    fireEvent.keyDown(preview, tap)

    expect(screen.getByText('Revealed w1')).toBeInTheDocument()
    expect(screen.queryByTestId('preview')).not.toBeInTheDocument()
  })
})
