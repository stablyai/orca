import { DndContext } from '@dnd-kit/core'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { useAppStore } from '@/store'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import TabBar from '../TabBar'

const noop = (): void => {}
const REPO_ID = 'changes-repo'
const WORKTREE_ID = `${REPO_ID}::/fixture/review-workspace`
const HEAD = 'b'.repeat(40)
const BASE = 'a'.repeat(40)
const menuOpenings = new WeakMap<HTMLElement, Promise<void>>()

async function openMenu(frame: HTMLElement): Promise<void> {
  const trigger = frame.querySelector<HTMLButtonElement>(
    '[data-contextual-tour-target="tab-create-menu"]'
  )
  trigger?.dispatchEvent(
    new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' })
  )
  trigger?.click()
  for (let i = 0; i < 40; i += 1) {
    if (frame.ownerDocument.querySelector('[role="menu"]')) {
      return
    }
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  throw new Error('The new tab menu did not open')
}

function WorkspaceTabs(): React.JSX.Element {
  const files = useAppStore((state) => state.openFiles)
  const activeFileId = useAppStore((state) => state.activeFileId)
  const activeTabType = useAppStore((state) => state.activeTabType)
  return (
    <div className="h-[360px] bg-background">
      <DndContext>
        <div className="@container/tab-strip h-8 bg-card">
          <TabBar
            tabs={[]}
            activeTabId={null}
            editorFiles={files}
            activeFileId={activeFileId}
            activeTabType={activeTabType}
            worktreeId={WORKTREE_ID}
            expandedPaneByTabId={{}}
            onActivate={noop}
            onClose={noop}
            onCloseOthers={noop}
            onCloseToRight={noop}
            onCloseToLeft={noop}
            onNewTerminalTab={noop}
            onNewBrowserTab={noop}
            onNewFileTab={noop}
            onOpenEntry={async () => {}}
            onSetCustomTitle={noop}
            onSetTabColor={noop}
            onTogglePaneExpand={noop}
          />
        </div>
      </DndContext>
    </div>
  )
}

export const menu = defineFixture({
  width: 480,
  store: {
    repos: [
      {
        id: REPO_ID,
        path: '/fixture/review-workspace',
        displayName: 'sample-app',
        badgeColor: 'blue',
        addedAt: 0
      }
    ],
    worktreesByRepo: {
      [REPO_ID]: [
        {
          id: WORKTREE_ID,
          repoId: REPO_ID,
          path: '/fixture/review-workspace',
          head: HEAD,
          branch: 'feature',
          isBare: false,
          isMainWorktree: true,
          displayName: 'feature',
          comment: '',
          linkedIssue: null,
          linkedLinearIssue: null,
          linkedPR: null,
          isArchived: false,
          isUnread: false,
          isPinned: false,
          sortOrder: 0,
          lastActivityAt: 0
        }
      ]
    },
    activeWorktreeId: WORKTREE_ID,
    settings: { ...getDefaultSettings('/fixture'), nativeChatProviders: {} },
    gitStatusByWorktree: {},
    gitBranchCompareSummaryByWorktree: {},
    gitBranchChangesByWorktree: {},
    detectedAgentIds: [],
    isDetectingAgents: false
  },
  setup: () => {
    window.api = {
      ...window.api,
      git: {
        ...window.api.git,
        status: async () => ({
          entries: [
            { path: 'src/pending.ts', status: 'modified', area: 'unstaged', added: 1, removed: 1 }
          ],
          conflictOperation: 'unknown',
          head: HEAD,
          branch: 'feature'
        }),
        branchCompare: async () => ({
          summary: {
            baseRef: 'main',
            baseOid: BASE,
            compareRef: 'HEAD',
            headOid: HEAD,
            mergeBase: BASE,
            changedFiles: 1,
            status: 'ready'
          },
          entries: [{ path: 'src/committed.ts', status: 'modified', added: 2, removed: 0 }]
        })
      },
      repos: {
        ...window.api.repos,
        getBaseRefDefault: async () => ({ defaultBaseRef: 'main', remoteCount: 1 })
      }
    }
  },
  render: () => <WorkspaceTabs />,
  interact: (frame) => {
    const opening = menuOpenings.get(frame) ?? openMenu(frame)
    menuOpenings.set(frame, opening)
    return opening
  }
})
