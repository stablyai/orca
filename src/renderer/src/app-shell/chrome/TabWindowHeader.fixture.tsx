import { defineFixture } from '../../component-fixtures/component-fixture'
import { useAppStore } from '@/store/index'
import { setWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { WindowClaim } from '../../../../shared/window-ownership/window-claims'
import { TabWindowHeader } from './TabWindowHeader'
import { WorkspaceWindowHeader } from './WorkspaceWindowHeader'
import type { SingleWorkspaceHeaderLayout } from './single-workspace-window-chrome'

const WORKSPACE_KEY = 'repo-orca::/repo/orca/acme-api'
const LAYOUT: SingleWorkspaceHeaderLayout = {
  isFullScreen: false,
  showRightSidebarControls: false,
  rightSidebarOpen: false
}

function seed(windowKind: 'workspace' | 'tab', claim: WindowClaim): void {
  const ownership = window.api.ownership
  if (ownership) {
    window.api.ownership = { ...ownership, windowKey: 'w4', windowKind }
  }
  useAppStore.setState((state) => ({
    repos: [
      ...state.repos,
      {
        id: 'repo-orca',
        path: '/repo/orca',
        displayName: 'orca',
        badgeColor: '#737373',
        addedAt: 0
      }
    ],
    worktreesByRepo: {
      ...state.worktreesByRepo,
      'repo-orca': [
        {
          id: WORKSPACE_KEY,
          repoId: 'repo-orca',
          path: '/repo/orca/acme-api',
          displayName: 'acme-api',
          branch: 'acme-api',
          head: '',
          isBare: false,
          isMainWorktree: false,
          linkedIssue: null,
          linkedPR: null,
          linkedLinearIssue: null,
          comment: '',
          isArchived: false,
          isUnread: false,
          isPinned: false,
          sortOrder: 0,
          lastActivityAt: 0
        }
      ]
    }
  }))
  setWindowOwnershipSnapshot({
    claims: [{ windowKey: 'w4', claims: [claim], windowNumber: 4 }],
    ownerByWorkspace: {}
  })
}

/** Stage 1's popped-out workspace window, for comparison. */
export const workspaceWindow = defineFixture({
  width: 900,
  setup: () =>
    seed('workspace', {
      kind: 'workspace',
      hostId: LOCAL_EXECUTION_HOST_ID,
      workspaceKey: WORKSPACE_KEY
    }),
  render: () => <WorkspaceWindowHeader layout={LAYOUT} />
})

export const tabWindow = defineFixture({
  width: 900,
  setup: () =>
    seed('tab', {
      kind: 'group',
      hostId: LOCAL_EXECUTION_HOST_ID,
      workspaceKey: WORKSPACE_KEY,
      groupId: 'g-popped'
    }),
  render: () => <TabWindowHeader layout={LAYOUT} />
})

export const tabWindowMenu = defineFixture({
  width: 900,
  setup: tabWindow.setup,
  render: tabWindow.render,
  interact: (frame) => {
    frame
      .querySelector<HTMLElement>('[data-testid="tab-window-more-menu"]')
      ?.dispatchEvent(
        new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' })
      )
  }
})
