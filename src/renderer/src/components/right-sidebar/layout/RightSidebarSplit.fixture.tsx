import { useRef, useState } from 'react'
import { Bot, Files, GitBranch, ListChecks, Plug, SplitSquareVertical } from 'lucide-react'
import { DndContext } from '@dnd-kit/core'
import { SidebarToggleIcon } from '@/components/icons/SidebarToggleIcon'
import { defineFixture } from '../../../component-fixtures/component-fixture'
import type { ActiveRightSidebarTab } from '../../../../../shared/ui-chrome/ui-chrome-types'
import type { ActivityBarItem } from '../activity-bar/activity-bar-buttons'
import { getTopActivityBarLayout } from '../activity-bar/activity-bar-overflow'
import { RightSidebarTopActivityBar } from '../activity-bar/right-sidebar-top-activity-bar'
import { RightSidebarPanelCard } from './right-sidebar-panel-card'
import { RightSidebarSecondaryHeader } from './right-sidebar-secondary-header'
import { RightSidebarSplitResizeHandle } from './right-sidebar-split-resize-handle'
import { RightSidebarSplitDropZones } from './right-sidebar-split-drop-zones'
import { RIGHT_SIDEBAR_TOP_ACTIVITY_STRIP_PADDING } from './right-sidebar-titlebar-drag-regions'

const DEMO_ITEMS: ActivityBarItem[] = [
  { id: 'explorer', icon: Files, title: 'Files', shortcut: '' },
  { id: 'source-control', icon: GitBranch, title: 'Source Control', shortcut: '' },
  { id: 'checks', icon: ListChecks, title: 'Checks', shortcut: '' },
  { id: 'vault', icon: Bot, title: 'Agents', shortcut: '' },
  {
    id: 'plugin:acme.monitor/panel',
    pluginKey: 'acme.monitor',
    icon: Plug,
    title: 'Monitor',
    shortcut: ''
  }
]

function SamplePanelBody({ tab }: { tab: ActiveRightSidebarTab }): React.JSX.Element {
  if (tab === 'vault') {
    return (
      <div className="flex flex-1 flex-col gap-1.5 p-3 text-xs">
        <div className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
          Active Agents
        </div>
        <div className="rounded-md border border-sidebar-border bg-background/60 px-2.5 py-2">
          <div className="font-medium text-foreground">refactor-auth-flow</div>
          <div className="text-[11px] text-muted-foreground">Running tests · 12s ago</div>
        </div>
        <div className="rounded-md border border-sidebar-border bg-background/60 px-2.5 py-2">
          <div className="font-medium text-foreground">fix-sidebar-split</div>
          <div className="text-[11px] text-muted-foreground">Ready for review</div>
        </div>
      </div>
    )
  }
  if (tab === 'source-control') {
    return (
      <div className="flex flex-1 flex-col gap-1 p-3 text-xs">
        <div className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
          Changes (3)
        </div>
        <div className="flex items-center justify-between py-0.5 text-foreground">
          <span>RightSidebar.tsx</span>
          <span className="text-[11px] text-git-graph-lane-1">M</span>
        </div>
        <div className="flex items-center justify-between py-0.5 text-foreground">
          <span>right-sidebar-split-state.ts</span>
          <span className="text-[11px] text-git-graph-lane-4">A</span>
        </div>
        <div className="flex items-center justify-between py-0.5 text-foreground">
          <span>right-sidebar-secondary-header.tsx</span>
          <span className="text-[11px] text-git-graph-lane-4">A</span>
        </div>
      </div>
    )
  }
  return (
    <div className="flex flex-1 flex-col gap-1 p-3 text-xs">
      <div className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">
        Workspace Files
      </div>
      <div className="py-0.5 text-foreground">src/renderer/src/components/right-sidebar/</div>
      <div className="pl-3 py-0.5 text-muted-foreground">RightSidebar.tsx</div>
      <div className="pl-3 py-0.5 text-muted-foreground">right-sidebar-panel-content.tsx</div>
      <div className="pl-3 py-0.5 text-muted-foreground">layout/right-sidebar-split-state.ts</div>
    </div>
  )
}

function SplitSidebarPreview({
  initialPrimary = 'vault',
  initialSecondary = null,
  initialRatio = 0.5,
  draggingTab = null
}: {
  initialPrimary?: ActiveRightSidebarTab
  initialSecondary?: ActiveRightSidebarTab | null
  initialRatio?: number
  draggingTab?: ActiveRightSidebarTab | null
}): React.JSX.Element {
  const [primary, setPrimary] = useState<ActiveRightSidebarTab>(initialPrimary)
  const [secondary, setSecondary] = useState<ActiveRightSidebarTab | null>(initialSecondary)
  const [ratio, setRatio] = useState(initialRatio)
  const splitContainerRef = useRef<HTMLDivElement | null>(null)
  const isSplit = secondary !== null

  const splitButton = (
    <button
      type="button"
      className={`sidebar-toggle mr-0.5 ${isSplit ? 'text-foreground' : ''}`}
      onClick={() =>
        setSecondary(isSplit ? null : primary === 'explorer' ? 'source-control' : 'explorer')
      }
      aria-label={isSplit ? 'Close lower split' : 'Split panel down'}
    >
      <SplitSquareVertical size={15} />
    </button>
  )
  const closeButton = (
    <button type="button" className="sidebar-toggle mr-1" aria-label="Toggle right sidebar">
      <SidebarToggleIcon side="right" size={16} />
    </button>
  )

  return (
    <DndContext>
      <div className="flex h-[560px] w-[340px] flex-col overflow-hidden border border-sidebar-border bg-app-canvas text-foreground">
        <RightSidebarTopActivityBar
          hasDesktopWindowChrome={false}
          topActivityStripRef={() => {}}
          topActivityLayout={getTopActivityBarLayout(
            DEMO_ITEMS,
            260,
            primary,
            RIGHT_SIDEBAR_TOP_ACTIVITY_STRIP_PADDING
          )}
          effectiveTab={primary}
          onSelectTab={setPrimary}
          checksStatus="pending"
          splitButton={splitButton}
          closeButton={closeButton}
          activityBarPosition="top"
          onChangeActivityBarPosition={() => {}}
          arrangementItems={DEMO_ITEMS}
        />
        <RightSidebarPanelCard activityBarPosition="top">
          <div
            ref={splitContainerRef}
            className="relative flex min-h-0 flex-1 flex-col overflow-hidden"
          >
            <div
              className="flex min-h-0 flex-col overflow-hidden"
              style={isSplit ? { flex: `${ratio} 1 0%` } : { flex: '1 1 0%' }}
            >
              <SamplePanelBody tab={primary} />
            </div>
            {isSplit && secondary !== null ? (
              <>
                <RightSidebarSplitResizeHandle
                  containerRef={splitContainerRef}
                  ratio={ratio}
                  onRatioChange={setRatio}
                />
                <div
                  className="flex min-h-0 flex-col overflow-hidden"
                  style={{ flex: `${1 - ratio} 1 0%` }}
                >
                  <RightSidebarSecondaryHeader
                    items={DEMO_ITEMS}
                    primaryTab={primary}
                    secondaryTab={secondary}
                    checksStatus="pending"
                    onSelectSecondaryTab={(tab) => {
                      if (tab === primary) {
                        setPrimary(secondary)
                        setSecondary(tab)
                      } else {
                        setSecondary(tab)
                      }
                    }}
                    onSwap={() => {
                      setPrimary(secondary)
                      setSecondary(primary)
                    }}
                    onClose={() => setSecondary(null)}
                  />
                  <SamplePanelBody tab={secondary} />
                </div>
              </>
            ) : null}
            <RightSidebarSplitDropZones
              activeDragTab={draggingTab}
              primaryTab={primary}
              secondaryTab={secondary}
            />
          </div>
        </RightSidebarPanelCard>
      </div>
    </DndContext>
  )
}

export const singlePaneBefore = defineFixture({
  width: 340,
  render: () => <SplitSidebarPreview initialPrimary="vault" initialSecondary={null} />
})

export const stackedSplitAfter = defineFixture({
  width: 340,
  render: () => (
    <SplitSidebarPreview
      initialPrimary="vault"
      initialSecondary="source-control"
      initialRatio={0.48}
    />
  )
})

export const dragDropOverlay = defineFixture({
  width: 340,
  render: () => (
    <SplitSidebarPreview initialPrimary="vault" initialSecondary={null} draggingTab="explorer" />
  )
})
