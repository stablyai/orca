import { defineFixture } from '../../component-fixtures/component-fixture'
import { useAppStore } from '@/store/index'
import { setWindowOwnershipSnapshot } from '@/lib/workspace/ownership/window-ownership-client'
import { ConfirmationDialogProvider } from '../../components/dismiss/confirmation/confirmation-dialog'
import TabGroupSplitLayout from '../../components/tab-group/TabGroupSplitLayout'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { WindowClaim } from '../../../../shared/window-ownership/window-claims'
import { WorkspaceWindowHeader } from './WorkspaceWindowHeader'
import type { SingleWorkspaceHeaderLayout } from './single-workspace-window-chrome'

const WT = 'repo-orca::/repo/orca/acme-api'
const LAYOUT: SingleWorkspaceHeaderLayout = {
  isFullScreen: false,
  showRightSidebarControls: false,
  rightSidebarOpen: true
}

const store = {
  repos: [
    { id: 'repo-orca', path: '/repo/orca', displayName: 'orca', badgeColor: '#737373', addedAt: 0 }
  ],
  worktreesByRepo: {
    'repo-orca': [
      {
        id: WT,
        repoId: 'repo-orca',
        path: '/repo/orca/acme-api',
        displayName: 'acme-api',
        branch: 'acme-api',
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
    ]
  },
  activeWorktreeId: WT,
  rightSidebarOpen: true,
  openFiles: ['server.ts', 'routes.ts'].map((name) => ({
    id: `/repo/orca/acme-api/${name}`,
    filePath: `/repo/orca/acme-api/${name}`,
    relativePath: name,
    worktreeId: WT,
    language: 'typescript',
    isDirty: false,
    mode: 'edit' as const
  })),
  unifiedTabsByWorktree: { [WT]: [] },
  groupsByWorktree: {},
  layoutByWorktree: {},
  activeGroupIdByWorktree: {}
}

function seed(windowKind: 'workspace' | 'tab', claim: WindowClaim, split = false): void {
  if (window.api.fs) {
    window.api.fs.readFile = () => new Promise<never>(() => {})
  }
  const ownership = window.api.ownership
  if (ownership) {
    window.api.ownership = { ...ownership, windowKey: 'w4', windowKind }
  }
  setWindowOwnershipSnapshot({
    claims: [{ windowKey: 'w4', claims: [claim], windowNumber: 4 }],
    ownerByWorkspace: {}
  })
  const state = useAppStore.getState()
  const first = state.createUnifiedTab(WT, 'editor', {
    entityId: '/repo/orca/acme-api/server.ts',
    label: 'server.ts'
  })
  if (split) {
    state.createUnifiedTabInSplit(
      WT,
      'editor',
      { sourceGroupId: first.groupId, splitDirection: 'right' },
      { entityId: '/repo/orca/acme-api/routes.ts', label: 'routes.ts' }
    )
  }
}

const groupClaim: WindowClaim = {
  kind: 'group',
  hostId: LOCAL_EXECUTION_HOST_ID,
  workspaceKey: WT,
  groupId: 'g-popped'
}

function Window({ header }: { header?: boolean }): React.JSX.Element {
  const layout = useAppStore((state) => state.layoutByWorktree[WT])
  const focusedGroupId = useAppStore((state) => state.activeGroupIdByWorktree[WT])
  return (
    <ConfirmationDialogProvider>
      <div className="flex h-[140px] flex-col border border-border bg-background">
        {header ? <WorkspaceWindowHeader layout={LAYOUT} /> : null}
        <div className="relative flex min-h-0 flex-1">
          {layout ? (
            <TabGroupSplitLayout
              layout={layout}
              worktreeId={WT}
              focusedGroupId={focusedGroupId}
              isWorktreeActive
            />
          ) : null}
        </div>
      </div>
    </ConfirmationDialogProvider>
  )
}

/** Before: the stage 1 pop-out shell, a header row above the strip. */
export const workspaceShell = defineFixture({
  width: 900,
  store,
  setup: () =>
    seed('workspace', { kind: 'workspace', hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: WT }),
  render: () => <Window header />
})

/** After: a tab window's strip is its only bar. */
export const tabWindow = defineFixture({
  width: 900,
  store,
  setup: () => seed('tab', groupClaim),
  render: () => <Window />
})

export const tabWindowSplit = defineFixture({
  width: 900,
  store,
  setup: () => seed('tab', groupClaim, true),
  render: () => <Window />
})

export const tabWindowMenu = defineFixture({
  width: 900,
  store,
  setup: () => seed('tab', groupClaim),
  render: () => <Window />,
  interact: (frame) => {
    frame
      .querySelector<HTMLElement>('[data-testid="tab-window-more-menu"]')
      ?.dispatchEvent(
        new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' })
      )
  }
})
