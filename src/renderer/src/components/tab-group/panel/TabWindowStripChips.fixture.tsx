import { defineFixture } from '../../../component-fixtures/component-fixture'
import { useAppStore } from '@/store/index'
import { useAppStoreEntry } from '@/store/use-app-store-keys'
import {
  setWindowOwnershipSnapshot,
  workspaceIdentityForRenderer
} from '@/lib/workspace/ownership/window-ownership-client'
import { ConfirmationDialogProvider } from '../../dismiss/confirmation/confirmation-dialog'
import TabGroupSplitLayout from '../TabGroupSplitLayout'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import { MAIN_WINDOW_KEY } from '../../../../../shared/window-ownership/window-claims'

const WT = 'repo-orca::/repo/orca/acme-api'
const WS_IDENTITY = workspaceIdentityForRenderer(WT, LOCAL_EXECUTION_HOST_ID)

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

function seedChip(tabIds: readonly string[]): void {
  if (window.api.fs) {
    window.api.fs.readFile = () => new Promise<never>(() => {})
  }
  const ownership = window.api.ownership
  if (ownership) {
    window.api.ownership = { ...ownership, windowKey: MAIN_WINDOW_KEY, windowKind: 'main' }
  }
  const state = useAppStore.getState()
  const first = state.createUnifiedTab(WT, 'editor', {
    entityId: '/repo/orca/acme-api/server.ts',
    label: 'server.ts'
  })
  state.createUnifiedTab(WT, 'editor', {
    entityId: '/repo/orca/acme-api/routes.ts',
    label: 'routes.ts'
  })
  setWindowOwnershipSnapshot({
    claims: [
      {
        windowKey: 'w4',
        windowNumber: 4,
        claims: [
          {
            kind: 'group',
            hostId: LOCAL_EXECUTION_HOST_ID,
            workspaceKey: WT,
            groupId: 'g-popped',
            returnTo: { groupId: first.groupId, beforeTabId: null }
          }
        ]
      }
    ],
    ownerByWorkspace: { [WS_IDENTITY]: MAIN_WINDOW_KEY },
    splitByWorkspace: {
      [WS_IDENTITY]: [
        {
          windowKey: 'w4',
          tabIds: [...tabIds]
        }
      ]
    }
  })
}

function StripPreview(): React.JSX.Element {
  const layout = useAppStoreEntry('layoutByWorktree', WT)
  const focusedGroupId = useAppStoreEntry('activeGroupIdByWorktree', WT)
  return (
    <ConfirmationDialogProvider>
      <div className="flex h-[120px] flex-col border border-border bg-background">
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

/** A workspace strip showing a chip for a single tab popped out into Window 4. */
export const singleTabChip = defineFixture({
  width: 900,
  store,
  setup: () => seedChip(['tab-popped-1']),
  render: () => <StripPreview />
})
