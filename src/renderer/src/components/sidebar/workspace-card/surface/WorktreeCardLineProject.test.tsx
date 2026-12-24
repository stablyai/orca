// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import { DEFAULT_BOT_SIDEBAR_VIEW } from '../../../../../../shared/bots/bot-sidebar-view'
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

const showIcon = (showWorkerProjectIcon: boolean): void =>
  useAppStore.setState({ botSidebarView: { ...DEFAULT_BOT_SIDEBAR_VIEW, showWorkerProjectIcon } })

function renderWorkers(roots: Worktree[], repos: Repo[], iconShown = true) {
  useAppStore.setState({ repos })
  showIcon(iconShown)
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
  return {
    container,
    icons: () =>
      [...container.querySelectorAll('[data-worktree-card-line-project]')].map(
        (slot) => slot.textContent
      )
  }
}

it("shows each computer's own project when two share an id, and nothing once it is gone", () => {
  const { icons } = renderWorkers([onLaptop, onStudio], [laptop, studio])
  expect(icons()).toEqual(['LA', 'ST'])
  act(() => useAppStore.setState({ repos: [studio] }))
  expect(icons()).toEqual(['', 'ST'])
  act(() => useAppStore.setState({ repos: [laptop] }))
  expect(icons()).toEqual(['LA', ''])
})

it('tells an SSH machine reached through a paired computer from the same one reached directly', () => {
  const { icons } = renderWorkers([onBoxThroughStudio], [boxThroughStudio, boxDirect])
  expect(icons()).toEqual(['PA'])
  act(() => useAppStore.setState({ repos: [boxDirect, studio] }))
  expect(icons()).toEqual([''])
})

it('leaves the project the hover card names alone, with the icon off or on', async () => {
  const { container, icons } = renderWorkers(
    [onBoxThroughStudio],
    [boxDirect, boxThroughStudio],
    false
  )
  const trigger = container.querySelector('[data-worktree-card-hover-trigger]')!
  // The card opens only for a pointer that really moves.
  fireEvent.pointerEnter(trigger, { pointerType: 'mouse', clientX: 1 })
  fireEvent.pointerMove(trigger, { pointerType: 'mouse', clientX: 2 })
  expect(await screen.findByText(/Paired project/, {}, { timeout: 5000 })).toBeTruthy()
  expect(icons()).toEqual([])
  act(() => showIcon(true))
  expect(screen.getByText(/Paired project/)).toBeTruthy()
  expect(icons()).toEqual(['PA'])
})
