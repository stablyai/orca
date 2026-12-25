// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import { AttachedWorktreeCards } from '../../sidebar/AttachedWorktreeCards'
import {
  FIXTURE_REPO,
  makeWorktree,
  seedWorkspaces
} from '../../sidebar/worktree-card-slot-fixture-seeds'
import { BotSidebarOptionsMenu } from '../sidebar/BotSidebarOptionsMenu'

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('each Worker display choice changes the worker rows and leaves the menu open', async () => {
  window.api = { ...window.api, ui: { ...window.api?.ui, set: vi.fn(async () => {}) } }
  const now = Date.UTC(2026, 0, 5, 12)
  vi.useFakeTimers({ now, toFake: ['Date'] })
  const waiting = {
    id: 'waiting',
    name: 'Waiting',
    agents: [{ agentType: 'codex', state: 'waiting' as const, minutesAgo: 2 }]
  }
  const quiet = { id: 'quiet', name: 'Quiet', agents: [], lastActivityMinutesAgo: 7 }
  seedWorkspaces([waiting, quiet], now)
  const { container } = render(
    <TooltipProvider>
      <BotSidebarOptionsMenu entries={[]} />
      <AttachedWorktreeCards
        roots={[makeWorktree(waiting, now), makeWorktree(quiet, now)]}
        lineageChildrenByParentIdentity={new Map()}
        compactLine
        lineOwnerHostId="local"
      />
    </TooltipProvider>
  )
  const count = (selector: string): number => container.querySelectorAll(selector).length
  const shown = () => ({
    badges: count('[data-worktree-card-line-project]'),
    names: count('[data-worktree-card-line-project-name]'),
    icons: count('[data-worktree-card-line-agent]'),
    quietTime: screen.queryByText('7m') !== null,
    mark: [...container.querySelectorAll('[data-worktree-card-slot="permission"]')].filter(
      (mark) => mark.closest('.sr-only') === null
    ).length
  })
  const today = { badges: 0, names: 0, icons: 2, quietTime: true, mark: 1 }
  expect(shown()).toEqual(today)

  fireEvent.keyDown(screen.getByRole('button', { name: 'Bot options' }), { key: 'Enter' })
  fireEvent.keyDown(await screen.findByRole('menuitem', { name: 'Worker display' }), {
    key: 'ArrowRight'
  })
  const choose = async (name: string): Promise<void> => {
    fireEvent.click(await screen.findByRole('menuitemcheckbox', { name }))
  }
  await choose('Project badge')
  await waitFor(() => expect(shown()).toEqual({ ...today, badges: 2 }))
  await choose('Project name')
  expect(shown()).toEqual({ ...today, badges: 2, names: 2 })
  expect(screen.getAllByText(FIXTURE_REPO.displayName)).toHaveLength(2)
  await choose('Agent icon')
  expect(shown()).toEqual({ ...today, badges: 2, names: 2, icons: 0 })
  await choose('Last activity time')
  expect(shown()).toEqual({ badges: 2, names: 2, icons: 0, quietTime: false, mark: 1 })
  await choose('Status indicator')
  expect(shown()).toEqual({ badges: 2, names: 2, icons: 0, quietTime: false, mark: 0 })
  expect(useAppStore.getState().botSidebarView.workerDisplay).toEqual({
    projectBadge: true,
    projectName: true,
    agentIcon: false,
    timestamp: false,
    status: false
  })
})
