import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { ConfirmationDialogProvider } from '../../../dismiss/confirmation/confirmation-dialog'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import type { Repo } from '#shared/repository/repo-types'
import type { Worktree } from '#shared/worktree/types'
import type { ProjectGroup } from '#shared/project/groups/project-group-types'
import WorktreeContextMenu from './WorktreeContextMenu'

const repo: Repo = {
  id: 'orca',
  path: '/preview/orca',
  displayName: 'orca',
  badgeColor: '',
  addedAt: 1
}

const worktree: Worktree = {
  id: 'orca::/preview/orca/release',
  repoId: repo.id,
  hostId: 'local',
  instanceId: 'release-instance',
  path: '/preview/orca/release',
  displayName: 'Prepare the release',
  branch: 'release',
  head: 'abc123',
  isBare: false,
  isMainWorktree: false,
  comment: '',
  linkedIssue: null,
  linkedPR: null,
  linkedLinearIssue: null,
  isArchived: false,
  isUnread: false,
  isPinned: false,
  sortOrder: 0,
  lastActivityAt: 1
}

const childWorktree: Worktree = {
  ...worktree,
  id: 'orca::/preview/orca/release-notes',
  instanceId: 'release-notes-instance',
  path: '/preview/orca/release-notes',
  displayName: 'Write release notes',
  branch: 'release-notes'
}

function menuFixture(
  fixtureRepo: Repo,
  fixtureWorktree: Worktree = worktree,
  extra: { children?: Worktree[]; projectGroups?: ProjectGroup[]; openSubmenu?: string } = {}
) {
  const children = extra.children ?? []
  const submenuLabel = extra.openSubmenu ?? (extra.projectGroups ? 'Project Group' : undefined)
  return defineFixture({
    width: extra.projectGroups ? 720 : submenuLabel ? 520 : 360,
    store: {
      ...(submenuLabel
        ? { settings: { ...getDefaultSettings('/preview'), uiLanguage: 'en' } }
        : {}),
      repos: [fixtureRepo],
      projectGroups: extra.projectGroups ?? [],
      worktreesByRepo: { [fixtureRepo.id]: [fixtureWorktree, ...children] },
      worktreeLineageById: Object.fromEntries(
        children.map((child) => [
          child.id,
          {
            worktreeId: child.id,
            worktreeInstanceId: child.instanceId ?? '',
            parentWorktreeId: fixtureWorktree.id,
            parentWorktreeInstanceId: fixtureWorktree.instanceId ?? '',
            origin: 'manual' as const,
            capture: { source: 'manual-action' as const, confidence: 'explicit' as const },
            createdAt: 1
          }
        ])
      )
    },
    render: () => (
      <ConfirmationDialogProvider>
        <div className="h-[640px] bg-background p-4 text-foreground">
          <WorktreeContextMenu worktree={fixtureWorktree}>
            <div className="text-sm">{fixtureWorktree.displayName}</div>
          </WorktreeContextMenu>
        </div>
      </ConfirmationDialogProvider>
    ),
    interact: async (frame) => {
      frame.querySelector('[data-worktree-context-menu-scope]')?.dispatchEvent(
        new MouseEvent('contextmenu', {
          bubbles: true,
          cancelable: true,
          clientX: 16,
          clientY: 40
        })
      )
      const deadline = performance.now() + 5000
      while (!frame.ownerDocument.querySelector('[role="menu"]') && performance.now() < deadline) {
        await new Promise(requestAnimationFrame)
      }
      if (submenuLabel) {
        const triggerDeadline = performance.now() + 2000
        let trigger: HTMLElement | undefined
        while (!trigger && performance.now() < triggerDeadline) {
          trigger = Array.from(
            frame.ownerDocument.querySelectorAll<HTMLElement>(
              '[data-slot="dropdown-menu-sub-trigger"]'
            )
          ).find((item) => item.textContent === submenuLabel)
          if (!trigger) {
            await new Promise(requestAnimationFrame)
          }
        }
        trigger?.focus()
        trigger?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
        const subDeadline = performance.now() + 2000
        while (
          frame.ownerDocument.querySelectorAll('[role="menu"]').length < 2 &&
          performance.now() < subDeadline
        ) {
          await new Promise(requestAnimationFrame)
        }
      }
    }
  })
}

export const open = menuFixture(repo)
export const copySubmenu = menuFixture(
  repo,
  { ...worktree, branch: 'refs/heads/feat/copy-branch-name' },
  { openSubmenu: 'Copy' }
)
export const copySubmenuDetached = menuFixture(
  repo,
  { ...worktree, branch: '', head: 'abc1234' },
  { openSubmenu: 'Copy' }
)
export const copySubmenuFolder = menuFixture({ ...repo, kind: 'folder' }, worktree, {
  openSubmenu: 'Copy'
})
export const primaryCheckout = menuFixture(repo, { ...worktree, isMainWorktree: true })
export const primaryCheckoutDeleteTooltip = defineFixture({
  ...primaryCheckout,
  width: 480,
  interact: async (frame) => {
    await primaryCheckout.interact?.(frame)
    await new Promise(requestAnimationFrame)
    const item = Array.from(
      frame.ownerDocument.querySelectorAll<HTMLElement>('[role="menuitem"]')
    ).find((entry) => entry.textContent === 'Delete Worktree')
    item?.dispatchEvent(new PointerEvent('pointermove', { bubbles: true, pointerType: 'mouse' }))
    await new Promise((resolve) => setTimeout(resolve, 700))
  }
})
export const withChild = menuFixture(repo, worktree, { children: [childWorktree] })
const projectGroups: ProjectGroup[] = ['Releases', 'Experiments'].map((name, index) => ({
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
export const groupedProject = menuFixture({ ...repo, projectGroupId: 'releases' }, worktree, {
  projectGroups
})
export const ungroupedProject = menuFixture(repo, worktree, { projectGroups })
export const folderProject = menuFixture({ ...repo, kind: 'folder' })
export const folderWorkspace = menuFixture(repo, { ...worktree, id: 'folder:release' })
const THREAD_ID = '6f1c2b1e-8a35-4c39-9d0b-1f7c5a0e2d44'
export const threadWithoutProject = menuFixture(repo, {
  ...worktree,
  id: `folder:${THREAD_ID}`,
  repoId: 'folder-workspace:thread-home-preview',
  path: `/preview/threads/${THREAD_ID}`,
  displayName: 'New thread'
})
export const sharedNoProjectFolder = menuFixture(repo, {
  ...worktree,
  id: `folder:${THREAD_ID}`,
  repoId: 'folder-workspace:thread-home-preview',
  path: '/preview/threads/home',
  displayName: 'No project'
})
export const recipeVm = menuFixture(
  { ...repo, connectionId: 'runtime-ssh-preview' },
  { ...worktree, hostId: 'ssh:runtime-ssh-preview' }
)
export const ssh = menuFixture(
  { ...repo, connectionId: 'preview' },
  { ...worktree, hostId: 'ssh:preview' }
)

function vmMenuFixture(status: 'running' | 'suspended' | 'resume_failed', waking = false) {
  const fixture = menuFixture(repo)
  return defineFixture({
    ...fixture,
    store: {
      ...fixture.store,
      ephemeralVmRuntimesByWorkspaceId: {
        [worktree.id]: {
          id: 'vm-1',
          workspaceId: worktree.id,
          status,
          runtimeEnvironmentId: 'vm',
          canSuspend: true
        }
      },
      wakingEphemeralVmWorkspaceIds: waking ? { [worktree.id]: true } : {}
    }
  })
}

export const vmRunning = vmMenuFixture('running')
export const vmSuspended = vmMenuFixture('suspended')
export const vmResumeFailed = vmMenuFixture('resume_failed')
export const vmWaking = vmMenuFixture('suspended', true)
