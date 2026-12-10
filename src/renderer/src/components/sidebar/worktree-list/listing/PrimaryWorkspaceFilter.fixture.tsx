import { useRef } from 'react'
import { useAppStore } from '@/store'
import { defineFixture } from '@/component-fixtures/component-fixture'
import { stubBots } from '@/component-fixtures/fixture-bots'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import type { VirtualizedScrollAnchor } from '@/lib/list-interaction/virtualized-scrolling/useVirtualizedScrollAnchor'
import { ConfirmationDialogProvider } from '../../../dismiss/confirmation/confirmation-dialog'
import SidebarHeader from '../../chrome/SidebarHeader'
import WorktreeList from './WorktreeList'

const repos: Repo[] = ['Atlas', 'Beacon'].map((name) => ({
  id: name,
  path: `/projects/${name}`,
  displayName: name,
  badgeColor: '#808080',
  addedAt: 0
}))
const worktreesByRepo = Object.fromEntries(
  repos.map((repo) => [
    repo.id,
    ['release', 'main', 'docs-update'].map((branch, index) =>
      makeWorktree({
        id: `${repo.id}::${repo.path}/${branch}`,
        repoId: repo.id,
        path: `${repo.path}/${branch}`,
        displayName: branch,
        branch: `refs/heads/${branch}`,
        isMainWorktree: index === 0
      })
    )
  ])
)

function Sidebar(): React.JSX.Element {
  const scrollOffsetRef = useRef(0)
  const scrollAnchorRef = useRef<VirtualizedScrollAnchor>(null)
  return (
    <ConfirmationDialogProvider>
      <div
        className="flex h-[470px] flex-col overflow-hidden bg-worktree-sidebar text-worktree-sidebar-foreground"
        data-sidebar-window=""
      >
        <SidebarHeader onWorkspaceBoardMenuOpenChange={() => {}} />
        <div className="flex min-h-0 flex-1 flex-col">
          <WorktreeList scrollOffsetRef={scrollOffsetRef} scrollAnchorRef={scrollAnchorRef} />
        </div>
      </div>
    </ConfirmationDialogProvider>
  )
}

const makeFixture = (
  hideSecondaryWorkspaces: boolean,
  interact?: (frame: HTMLElement) => Promise<void>
) =>
  defineFixture({
    width: interact ? 680 : 340,
    setup: () => stubBots([]),
    store: { repos, worktreesByRepo, groupBy: 'repo', sortBy: 'name', hideSecondaryWorkspaces },
    render: () => (
      <div className="w-80">
        <Sidebar />
      </div>
    ),
    interact
  })

export const allWorkspaces = makeFixture(false)
export const primaryOnly = makeFixture(true)

export const togglePrimaryOnly = makeFixture(false, async (frame) => {
  const trigger = frame.querySelector<HTMLButtonElement>('button[aria-label="Workspace options"]')
  if (!trigger) {
    throw new Error('Workspace options missing')
  }
  trigger.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
  const deadline = performance.now() + 10_000
  let option: HTMLButtonElement | undefined
  while (performance.now() < deadline) {
    option = Array.from(document.querySelectorAll<HTMLButtonElement>('button[role="switch"]')).find(
      (button) => button.textContent?.trim() === 'Primary workspaces only'
    )
    if (option) {
      break
    }
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()))
  }
  if (!option) {
    throw new Error('Primary workspace filter missing')
  }
  option.click()
  if (!useAppStore.getState().hideSecondaryWorkspaces) {
    throw new Error('Primary workspace filter did not turn on')
  }
})
