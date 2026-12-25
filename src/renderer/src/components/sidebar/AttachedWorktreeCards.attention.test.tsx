// @vitest-environment happy-dom
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import { DEFAULT_BOT_SIDEBAR_VIEW } from '../../../../shared/bots/sidebar/bot-sidebar-view'
import { AttachedWorktreeCards } from './AttachedWorktreeCards'
import {
  FIXTURE_REPO,
  makeWorktree,
  seedWorkspaces,
  type WorkspaceSeed
} from './worktree-card-slot-fixture-seeds'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
})

it('shows a waiting agent on a one-line card even when agent lists are set to stay open', () => {
  const now = Date.UTC(2026, 0, 5, 12)
  vi.useFakeTimers({ now })
  const seed: WorkspaceSeed = {
    id: 'worker',
    name: 'Test the restore',
    agents: [
      { agentType: 'claude', state: 'working', minutesAgo: 1 },
      { agentType: 'codex', state: 'waiting', minutesAgo: 2 }
    ]
  }
  const worktree = { ...makeWorktree(seed, now), hostId: 'local' as const }
  seedWorkspaces([seed], now)
  useAppStore.setState({
    settings: getDefaultSettings('/home/fixture'),
    agentActivityDisplayMode: 'full',
    worktreeCardProperties: ['status', 'inline-agents'],
    worktreesByRepo: { [FIXTURE_REPO.id]: [worktree] }
  })

  render(
    <TooltipProvider>
      <AttachedWorktreeCards
        roots={[worktree]}
        lineageChildrenByParentIdentity={new Map()}
        compactLine
        lineOwnerHostId="local"
      />
    </TooltipProvider>
  )

  expect(screen.queryByRole('img', { name: 'Needs permission' })).not.toBeNull()
  expect(screen.queryByText(/^\d+m$/)).toBeNull()

  // Hidden by Worker display, the state is still read out and the time takes its place.
  act(() =>
    useAppStore.setState({
      botSidebarView: {
        ...DEFAULT_BOT_SIDEBAR_VIEW,
        workerDisplay: { ...DEFAULT_BOT_SIDEBAR_VIEW.workerDisplay, status: false }
      }
    })
  )
  const mark = screen.getByRole('img', { name: 'Needs permission' })
  expect(mark.closest('.sr-only')).not.toBeNull()
  expect(screen.queryByText(/^\d+m$/)).not.toBeNull()
})

it('shows a disconnected worker’s time once its status is hidden', () => {
  const now = Date.UTC(2026, 0, 5, 12)
  vi.useFakeTimers({ now, toFake: ['Date'] })
  const seed: WorkspaceSeed = {
    id: 'worker',
    name: 'Worker',
    agents: [],
    lastActivityMinutesAgo: 7
  }
  const worktree = { ...makeWorktree(seed, now), hostId: 'ssh:box' as const }
  seedWorkspaces([seed], now)
  useAppStore.setState({
    repos: [{ ...FIXTURE_REPO, connectionId: 'box' }],
    worktreesByRepo: { [FIXTURE_REPO.id]: [worktree] },
    botSidebarView: DEFAULT_BOT_SIDEBAR_VIEW
  })
  render(
    <TooltipProvider>
      <AttachedWorktreeCards
        roots={[worktree]}
        lineageChildrenByParentIdentity={new Map()}
        compactLine
        lineOwnerHostId="local"
      />
    </TooltipProvider>
  )
  expect(screen.getByText('offline').closest('.sr-only')).toBeNull()
  expect(screen.queryByText('7m')).toBeNull()
  act(() =>
    useAppStore.setState({
      botSidebarView: {
        ...DEFAULT_BOT_SIDEBAR_VIEW,
        workerDisplay: { ...DEFAULT_BOT_SIDEBAR_VIEW.workerDisplay, status: false }
      }
    })
  )
  expect(screen.getByText('offline').closest('.sr-only')).not.toBeNull()
  expect(screen.queryByText('7m')).not.toBeNull()
})
