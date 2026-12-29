import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { DropdownMenu, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import type { ProjectGroup } from '../../../../../../shared/project/groups/project-group-types'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import type { RepoHeaderProjectActions } from './repo-header-project-actions'
import { RepoHeaderProjectActionsMenuContent } from './RepoHeaderProjectActionsMenuContent'

const repo: Repo = {
  id: 'orca',
  path: '/preview/orca',
  displayName: 'orca',
  badgeColor: '',
  addedAt: 1
}

const localGroups: ProjectGroup[] = ['Releases', 'Experiments', 'Clients'].map((name, index) => ({
  id: name.toLowerCase(),
  name,
  parentPath: null,
  parentGroupId: null,
  createdFrom: 'manual',
  tabOrder: index,
  isCollapsed: false,
  color: null,
  createdAt: 1,
  updatedAt: 1
}))

const noop = (): void => {}
const actions: RepoHeaderProjectActions = {
  getWorktreeVisibilityDefaults: () => undefined,
  onOpenRepoSettings: noop,
  onOpenWorktreeVisibility: noop,
  onCreateGroupFromRepo: noop,
  onMoveProjectToGroup: noop,
  onRemoveProjectFromGroup: noop,
  onRemoveProject: noop,
  onCreateForRepo: noop
}

async function openMoveToGroup(frame: HTMLElement): Promise<void> {
  const trigger = frame.querySelector<HTMLButtonElement>('[data-fixture-trigger]')
  trigger?.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 }))
  trigger?.click()
  await new Promise((resolve) => setTimeout(resolve, 60))
  const subTrigger = Array.from(
    document.querySelectorAll<HTMLElement>('[data-slot="dropdown-menu-sub-trigger"]')
  ).find((item) => item.textContent?.includes('Move to group'))
  subTrigger?.focus()
  subTrigger?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
  await new Promise((resolve) => setTimeout(resolve, 80))
}

function moveToGroupFixture(projectGroups: ProjectGroup[]) {
  return defineFixture({
    width: 520,
    render: () => (
      <div className="h-[420px] bg-background p-4 text-foreground">
        <DropdownMenu>
          <DropdownMenuTrigger data-fixture-trigger>orca</DropdownMenuTrigger>
          <RepoHeaderProjectActionsMenuContent
            repo={repo}
            label="orca"
            projectGroups={projectGroups}
            actions={actions}
            resolvedWindowEntries={null}
            align="start"
          />
        </DropdownMenu>
      </div>
    ),
    interact: openMoveToGroup
  })
}

// Paired hosts can each hold a copy of the same group ids.
export const groupsCopiedOnPairedHosts = moveToGroupFixture([
  ...localGroups,
  ...['runtime:studio', 'runtime:build-box'].flatMap((executionHostId) =>
    localGroups.map((group) => ({ ...group, executionHostId }))
  )
])

export const someGroupsOnAnotherHost = moveToGroupFixture(
  localGroups.map((group, index) =>
    index === 0 ? { ...group, executionHostId: 'runtime:studio' } : group
  )
)

export const remoteProjectActions = defineFixture({
  width: 360,
  render: () => (
    <div className="h-[420px] bg-background p-4 text-foreground">
      <DropdownMenu defaultOpen>
        <DropdownMenuTrigger data-fixture-trigger>orca-remote</DropdownMenuTrigger>
        <RepoHeaderProjectActionsMenuContent
          repo={{ ...repo, id: 'orca-remote', executionHostId: 'runtime:studio' }}
          label="orca-remote"
          projectGroups={[]}
          actions={actions}
          resolvedWindowEntries={null}
          align="start"
        />
      </DropdownMenu>
    </div>
  )
})
