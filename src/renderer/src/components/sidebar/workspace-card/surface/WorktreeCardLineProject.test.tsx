// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import { DEFAULT_BOT_SIDEBAR_VIEW } from '../../../../../../shared/bots/sidebar/bot-sidebar-view'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { AttachedWorktreeCards } from '../../AttachedWorktreeCards'
import { makeWorktree } from '../../worktree-card-slot-fixture-seeds'

afterEach(cleanup)

const worktree = makeWorktree({ id: 'worker', name: 'Worker', agents: [] }, 1)
const onLaptop: Worktree = { ...worktree, hostId: 'local' }
const onStudio: Worktree = {
  ...worktree,
  hostId: 'runtime:studio',
  runtimeOwnerEnvironmentId: 'studio'
}
/** On an SSH machine that the paired studio computer reaches. */
const onBoxThroughStudio: Worktree = { ...onStudio, hostId: 'ssh:box' }

const project = (displayName: string, text: string, host: Partial<Repo>): Repo => ({
  id: worktree.repoId,
  path: '/repo',
  displayName,
  badgeColor: '#737373',
  addedAt: 0,
  repoIcon: { type: 'letters', text },
  ...host
})
const laptop = project('Laptop project', 'LA', {})
const studio = project('Studio project', 'ST', { executionHostId: 'runtime:studio' })
const boxDirect = project('Direct project', 'DI', { connectionId: 'box' })
const boxThroughStudio = project('Paired project', 'PA', {
  executionHostId: 'runtime:studio',
  connectionId: 'box'
})

function renderWorkers(roots: Worktree[], repos: Repo[]) {
  useAppStore.setState({
    repos,
    botSidebarView: {
      ...DEFAULT_BOT_SIDEBAR_VIEW,
      workerDisplay: { ...DEFAULT_BOT_SIDEBAR_VIEW.workerDisplay, projectBadge: true }
    }
  })
  const { container } = render(
    <TooltipProvider>
      <AttachedWorktreeCards
        roots={roots}
        lineageChildrenByParentIdentity={new Map()}
        compactLine
        lineOwnerHostId="local"
      />
    </TooltipProvider>
  )
  return () =>
    [...container.querySelectorAll('[data-bot-sidebar-line]')].map(
      (row) => row.querySelector('[data-worktree-card-line-project]')?.textContent ?? null
    )
}

it("shows each computer's own project when two share an id, and nothing once it is gone", () => {
  const badges = renderWorkers([onLaptop, onStudio], [laptop, studio])
  expect(badges()).toEqual(['LA', 'ST'])
  act(() => useAppStore.setState({ repos: [studio] }))
  expect(badges()).toEqual([null, 'ST'])
  act(() => useAppStore.setState({ repos: [laptop] }))
  expect(badges()).toEqual(['LA', null])
})

it('tells an SSH machine reached through a paired computer from the same one reached directly', () => {
  const badges = renderWorkers([onBoxThroughStudio], [boxThroughStudio, boxDirect])
  expect(badges()).toEqual(['PA'])
  act(() => useAppStore.setState({ repos: [boxDirect, studio] }))
  expect(badges()).toEqual([null])
})
