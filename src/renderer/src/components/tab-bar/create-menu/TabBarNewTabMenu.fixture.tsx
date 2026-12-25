import { DndContext } from '@dnd-kit/core'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import TabBar from '../TabBar'

const noop = (): void => {}
const FIXTURE_REPO_ID = 'fixture-repo'
const FIXTURE_WORKTREE_ID = `${FIXTURE_REPO_ID}::/fixture/workspace`

export const createMenuOpen = defineFixture({
  width: 480,
  store: {
    repos: [
      {
        id: FIXTURE_REPO_ID,
        path: '/fixture/repo',
        displayName: 'sample-app',
        badgeColor: '#3b82f6',
        addedAt: 0
      }
    ],
    worktreesByRepo: {
      [FIXTURE_REPO_ID]: [
        {
          id: FIXTURE_WORKTREE_ID,
          repoId: FIXTURE_REPO_ID,
          path: '/fixture/workspace',
          head: 'main',
          branch: 'main',
          isBare: false,
          isMainWorktree: true,
          displayName: 'main',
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
    activeWorktreeId: FIXTURE_WORKTREE_ID,
    settings: {
      ...getDefaultSettings('/fixture'),
      nativeChatProviders: {}
    },
    detectedAgentIds: ['claude', 'codex'],
    isDetectingAgents: false
  },
  render: () => (
    <div className="h-[360px] bg-background">
      <DndContext>
        <div className="@container/tab-strip h-8 bg-card">
          <TabBar
            tabs={[
              {
                id: 'tab-0',
                worktreeId: FIXTURE_WORKTREE_ID,
                ptyId: null,
                title: 'Terminal 1',
                customTitle: null,
                color: null,
                sortOrder: 0,
                createdAt: 0
              }
            ]}
            activeTabId="tab-0"
            activeTabType="terminal"
            worktreeId={FIXTURE_WORKTREE_ID}
            groupId="tab-create-menu-group"
            expandedPaneByTabId={{}}
            showAgentLaunchItems
            onActivate={noop}
            onClose={noop}
            onCloseOthers={noop}
            onCloseToRight={noop}
            onCloseToLeft={noop}
            onNewTerminalTab={noop}
            onNewBrowserTab={noop}
            onNewFileTab={noop}
            onSetCustomTitle={noop}
            onSetTabColor={noop}
            onTogglePaneExpand={noop}
          />
        </div>
      </DndContext>
    </div>
  ),
  interact: async (frame) => {
    const trigger = frame.querySelector<HTMLButtonElement>(
      '[data-contextual-tour-target="tab-create-menu"]'
    )
    trigger?.dispatchEvent(
      new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' })
    )
    trigger?.click()
    for (let i = 0; i < 40; i += 1) {
      if (frame.ownerDocument.querySelector('[role="menu"]')) {
        break
      }
      await new Promise((resolve) => setTimeout(resolve, 25))
    }
    await new Promise((resolve) => setTimeout(resolve, 150))
  }
})
