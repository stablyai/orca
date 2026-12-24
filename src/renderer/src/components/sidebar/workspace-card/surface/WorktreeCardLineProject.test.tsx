// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import { DEFAULT_BOT_SIDEBAR_VIEW } from '../../../../../../shared/bots/bot-sidebar-view'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { AttachedWorktreeCards } from '../../AttachedWorktreeCards'
import { makeWorktree } from '../../worktree-card-slot-fixture-seeds'

afterEach(cleanup)

it("shows each computer's own project when two share an id, and nothing once it is gone", () => {
  const worktree = makeWorktree({ id: 'worker', name: 'Worker', agents: [] }, 1)
  const here = { ...worktree, hostId: 'local' as const }
  const there = {
    ...worktree,
    hostId: 'runtime:studio' as const,
    runtimeOwnerEnvironmentId: 'studio'
  }
  const repo: Repo = {
    id: worktree.repoId,
    path: '/repo',
    displayName: 'Here',
    badgeColor: '#737373',
    addedAt: 0,
    repoIcon: { type: 'letters', text: 'HE' }
  }
  const studioRepo: Repo = {
    ...repo,
    displayName: 'There',
    executionHostId: 'runtime:studio',
    repoIcon: { type: 'letters', text: 'TH' }
  }
  useAppStore.setState({
    repos: [repo, studioRepo],
    botSidebarView: { ...DEFAULT_BOT_SIDEBAR_VIEW, showWorkerProjectIcon: true }
  })
  const { container } = render(
    <TooltipProvider>
      <AttachedWorktreeCards
        roots={[here, there]}
        lineageChildrenByParentIdentity={new Map()}
        compactLine
        lineOwnerHostId="local"
      />
    </TooltipProvider>
  )
  const icons = (): (string | null)[] =>
    [...container.querySelectorAll('[data-worktree-card-line-project]')].map(
      (slot) => slot.textContent
    )

  expect(icons()).toEqual(['HE', 'TH'])
  act(() => useAppStore.setState({ repos: [studioRepo] }))
  expect(icons()).toEqual(['', 'TH'])
  act(() => useAppStore.setState({ repos: [repo] }))
  expect(icons()).toEqual(['HE', ''])
})
