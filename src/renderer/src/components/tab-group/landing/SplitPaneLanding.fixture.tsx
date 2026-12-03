import { defineFixture } from '../../../component-fixtures/component-fixture'
import { useAppStore } from '@/store/index'
import { ConfirmationDialogProvider } from '../../dismiss/confirmation/confirmation-dialog'
import TabGroupSplitLayout from '../TabGroupSplitLayout'
import { SplitPaneLanding } from './SplitPaneLanding'

function Pane({ height = 440 }: { height?: number }): React.JSX.Element {
  return (
    <div className="relative" style={{ height }}>
      <SplitPaneLanding worktreeId="wt" groupId="g" autoFocus onClosePane={() => undefined} />
    </div>
  )
}

function typeQuery(frame: HTMLElement, value: string): void {
  const input = frame.querySelector<HTMLInputElement>('[cmdk-input]')
  if (!input) {
    return
  }
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, value)
  input.dispatchEvent(new Event('input', { bubbles: true }))
}

export const open = defineFixture({ width: 560, render: () => <Pane /> })

export const typing = defineFixture({
  width: 560,
  render: () => <Pane />,
  interact: (frame) => typeQuery(frame, 'mar')
})

export const noMatches = defineFixture({
  width: 560,
  render: () => <Pane />,
  interact: (frame) => typeQuery(frame, 'zzz')
})

export const narrow = defineFixture({ width: 260, render: () => <Pane /> })

export const card260 = defineFixture({ width: 324, render: () => <Pane /> })

// Why: the frame and pane padding plus the scroll gutter take 64px, so these cards are 288px (short placeholder, shortcuts kept) and 320px (full placeholder and shortcuts).
export const medium = defineFixture({ width: 352, render: () => <Pane /> })

export const mediumWide = defineFixture({ width: 384, render: () => <Pane /> })

const SPLIT_WT = 'preview-repo::/preview/repo/feature'

function SplitWorkspace(): React.JSX.Element {
  const layout = useAppStore((state) => state.layoutByWorktree[SPLIT_WT])
  const focusedGroupId = useAppStore((state) => state.activeGroupIdByWorktree[SPLIT_WT])
  return (
    <ConfirmationDialogProvider>
      <div className="relative flex h-[440px] border border-border bg-background">
        {layout ? (
          <TabGroupSplitLayout
            layout={layout}
            worktreeId={SPLIT_WT}
            focusedGroupId={focusedGroupId}
            isWorktreeActive
          />
        ) : null}
      </div>
    </ConfirmationDialogProvider>
  )
}

export const splitContext = defineFixture({
  width: 920,
  store: {
    repos: [
      { id: 'preview-repo', path: '/preview/repo', displayName: 'repo', badgeColor: '', addedAt: 1 }
    ],
    worktreesByRepo: {
      'preview-repo': [
        {
          id: SPLIT_WT,
          repoId: 'preview-repo',
          path: '/preview/repo/feature',
          displayName: 'feature',
          branch: 'feature',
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
    activeWorktreeId: SPLIT_WT,
    openFiles: [
      {
        id: '/preview/repo/feature/notes.ts',
        filePath: '/preview/repo/feature/notes.ts',
        relativePath: 'notes.ts',
        worktreeId: SPLIT_WT,
        language: 'typescript',
        isDirty: false,
        mode: 'edit' as const
      }
    ],
    unifiedTabsByWorktree: { [SPLIT_WT]: [] },
    groupsByWorktree: {},
    layoutByWorktree: {},
    activeGroupIdByWorktree: {}
  },
  setup: () => {
    const state = useAppStore.getState()
    const tab = state.createUnifiedTab(SPLIT_WT, 'editor', {
      entityId: '/preview/repo/feature/notes.ts',
      label: 'notes.ts'
    })
    state.createEmptySplitGroup(SPLIT_WT, tab.groupId, 'right', { activate: true, landing: true })
  },
  render: () => <SplitWorkspace />
})
