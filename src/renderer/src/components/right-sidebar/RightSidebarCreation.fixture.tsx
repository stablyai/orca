import { useState } from 'react'
import { defineFixture } from '../../component-fixtures/component-fixture'
import { botPanelPage, stubBotPanel } from '../../component-fixtures/fixture-bot-panel'
import { RightSidebarToggle } from '@/app-shell/chrome/RightSidebarToggle'
import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import { resetBotPanelMemoryForTests } from '@/components/bots/use-bot-panel-memory'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { useTranslate } from '@/i18n/use-translate'
import { defaultFileSearchState } from '@/store/slices/editor/search/file-search-state'
import { selectWorktreeCreationSurfaceShown } from '@/lib/workspace/creation/worktree-creation-surface-state'
import { makePendingWorktreeCreation } from '@/lib/workspace/creation/pending-worktree-creation.test-fixture'
import { ActivityBarButton } from './activity-bar/activity-bar-buttons'
import { getTopActivityBarLayout } from './activity-bar/activity-bar-overflow'
import { useRightSidebarActivityItems } from './activity-bar/use-right-sidebar-activity-items'
import { useMeasuredWidth } from './layout/right-sidebar-measured-width'
import { measureTabTitle } from './right-sidebar-tab-title-width'
import type { BotActivity } from '../../../../shared/bots/bot-activity-model'
import { canShowRightSidebarForView } from './visibility/right-sidebar-visibility'
import RightSidebar from './RightSidebar'
import { makeRepo, makeWorktree } from '../worktree-jump/worktree-jump-palette-test-fixtures'

// The bot's chat is blocked on its owner, so a leak shows as its tabs or the toggle's count.
const QUIET: BotActivity = {
  workers: [],
  inProgress: [],
  completed: [],
  automations: [],
  waits: [],
  upNext: { state: { running: false, seenAt: 0 }, items: [] }
}

/** A new worktree being created while the bot page is still the active workspace. */
function creatingFromBotPage(open: boolean): Partial<AppState> {
  return {
    ...botPanelPage(open, 'blocked'),
    activeView: 'terminal',
    activePendingCreationId: 'fixture-creation',
    pendingWorktreeCreations: {
      'fixture-creation': makePendingWorktreeCreation({ creationId: 'fixture-creation' })
    }
  }
}

// The presentation fixtures isolate the tab strip and placeholder at narrow widths.
function CreationPanelFrame(): React.JSX.Element {
  const t = useTranslate()
  const { visibleItems } = useRightSidebarActivityItems({ rightSidebarOpen: true })
  const tab = useAppStore((s) => s.rightSidebarEffectiveTab ?? s.rightSidebarTab)
  const creating = useAppStore(selectWorktreeCreationSurfaceShown)
  const [stripWidth, setStripWidth] = useState<number | null>(null)
  const stripRef = useMeasuredWidth(setStripWidth)
  const { compactIds } = getTopActivityBarLayout(visibleItems, stripWidth, tab, 0, measureTabTitle)
  return (
    <div className="flex min-h-[240px] flex-col border-l border-border bg-sidebar">
      <div className="flex h-[36px] min-h-[36px] items-center border-b border-border">
        <div ref={stripRef} className="flex min-w-0 flex-1 gap-0.5" data-fixture-tabs="">
          {visibleItems.map((item) => (
            <ActivityBarButton
              key={item.id}
              item={item}
              active={item.id === tab}
              onClick={() => {}}
              layout="top"
              compact={compactIds.has(item.id)}
            />
          ))}
        </div>
      </div>
      {creating ? (
        <div className="flex flex-1 items-center justify-center px-4 text-center text-[11px] text-muted-foreground">
          {t(
            'auto.components.right.sidebar.index.creatingWorkspace',
            'Available when the workspace is ready'
          )}
        </div>
      ) : (
        <div className="flex-1" data-fixture-panel={tab} />
      )}
    </div>
  )
}

function ClosedToggleFrame(): React.JSX.Element {
  return (
    <div className="flex h-10 items-center justify-end border-b border-border px-2">
      <RightSidebarToggle />
    </div>
  )
}

export const creatingOpen = defineFixture({
  width: 360,
  store: creatingFromBotPage(true),
  setup: stubBotPanel(QUIET),
  render: () => <CreationPanelFrame />
})

export const creatingNarrow = defineFixture({
  width: 240,
  store: creatingFromBotPage(true),
  setup: stubBotPanel(QUIET),
  render: () => <CreationPanelFrame />
})

export const creatingClosedToggle = defineFixture({
  width: 200,
  store: creatingFromBotPage(false),
  setup: stubBotPanel(QUIET),
  render: () => <ClosedToggleFrame />,
  interact: (frame) => {
    frame.querySelector<HTMLButtonElement>('button')?.focus()
  }
})

// Cancel returns to the bot page: its own tabs come back.
export const cancelledBackToBot = defineFixture({
  width: 360,
  store: creatingFromBotPage(true),
  setup: stubBotPanel(QUIET),
  render: () => <CreationPanelFrame />,
  interact: () => {
    useAppStore.setState({ activePendingCreationId: null, pendingWorktreeCreations: {} })
  }
})

function CreationInteractionFrame(): React.JSX.Element {
  const showSidebar = useAppStore((s) => canShowRightSidebarForView(s.activeView))
  const open = useAppStore((s) => s.rightSidebarOpen)
  return (
    <ConfirmationDialogProvider>
      <div className="flex h-96 justify-end">
        {showSidebar && !open && <RightSidebarToggle />}
        {showSidebar && <RightSidebar />}
      </div>
    </ConfirmationDialogProvider>
  )
}

const interactionWorktree = makeWorktree('repo-1::/repos/repo-1/main', 'main', {
  path: '/repos/repo-1/main'
})
const stubInteractionBot = stubBotPanel(QUIET)

export const interaction = defineFixture({
  width: 768,
  store: {
    ...botPanelPage(false, 'blocked'),
    activeView: 'terminal',
    activeWorktreeId: interactionWorktree.id,
    activeWorkspaceKey: null,
    activityBarPosition: 'side',
    rightSidebarTab: 'explorer',
    rightSidebarExplorerView: 'search',
    rightSidebarExplorerViewByWorktree: { [interactionWorktree.id]: 'search' },
    fileSearchStateByWorktree: {
      [interactionWorktree.id]: {
        ...defaultFileSearchState(),
        active: true,
        query: 'saved search',
        seedRequestId: 1,
        seedKind: 'query'
      }
    },
    repos: [makeRepo()],
    worktreesByRepo: { 'repo-1': [interactionWorktree] }
  },
  setup: () => {
    resetBotPanelMemoryForTests()
    window.localStorage.removeItem('orca.bots.panelClosed')
    stubInteractionBot()
    Reflect.set(window.api, 'fs', {
      ...window.api.fs,
      listFiles: async () => [],
      cancelListFiles: async () => undefined,
      search: async () => ({ files: [], totalMatches: 0, truncated: false }),
      cancelSearch: async () => undefined
    })
  },
  render: () => <CreationInteractionFrame />
})
