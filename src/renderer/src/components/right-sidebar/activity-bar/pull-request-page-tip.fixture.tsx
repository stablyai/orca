import { useState } from 'react'
import { Files, GitBranch, GitPullRequest } from 'lucide-react'
import { defineFixture } from '@/component-fixtures/component-fixture'
import { ContextualTourOverlay } from '@/components/contextual-tours/ContextualTourOverlay'
import { SidebarToggleIcon } from '@/components/icons/SidebarToggleIcon'
import type { ActiveRightSidebarTab } from '../../../../../shared/ui-chrome/ui-chrome-types'
import type { ActivityBarItem } from './activity-bar-buttons'
import { getTopActivityBarLayout } from './activity-bar-overflow'
import { RightSidebarTopActivityBar } from './right-sidebar-top-activity-bar'
import { AgentSessionHistoryIcon } from './agent-session-history-icon'
import { useMeasuredWidth } from '../layout/right-sidebar-measured-width'
import { RIGHT_SIDEBAR_TOP_ACTIVITY_STRIP_PADDING } from '../layout/right-sidebar-titlebar-drag-regions'
import { usePullRequestPageTip } from './use-pull-request-page-tip'

const REPO_ITEMS: ActivityBarItem[] = [
  { id: 'explorer', icon: Files, title: 'Explorer', shortcut: '' },
  { id: 'vault', icon: AgentSessionHistoryIcon, title: 'Agents', shortcut: '' },
  { id: 'source-control', icon: GitBranch, title: 'Source Control', shortcut: '' },
  { id: 'checks', icon: GitPullRequest, title: 'Pull request', shortcut: '' }
]

// A repo workspace with an open PR, as the sidebar shows it on first visit.
function RepoBarWithPullRequest(): React.JSX.Element {
  const [activeTab, setActiveTab] = useState<ActiveRightSidebarTab>('explorer')
  const [stripWidth, setStripWidth] = useState<number | null>(null)
  const stripRef = useMeasuredWidth(setStripWidth)
  usePullRequestPageTip(true)
  return (
    <div className="h-40 bg-app-canvas text-foreground" style={{ width: 360 }}>
      <RightSidebarTopActivityBar
        hasDesktopWindowChrome={false}
        topActivityStripRef={stripRef}
        topActivityLayout={getTopActivityBarLayout(
          REPO_ITEMS,
          stripWidth,
          activeTab,
          RIGHT_SIDEBAR_TOP_ACTIVITY_STRIP_PADDING
        )}
        effectiveTab={activeTab}
        onSelectTab={setActiveTab}
        checksStatus={null}
        closeButton={
          <button type="button" className="sidebar-toggle mr-1" aria-label="Toggle right sidebar">
            <SidebarToggleIcon side="right" size={16} />
          </button>
        }
        activityBarPosition="top"
        onChangeActivityBarPosition={() => {}}
        arrangementItems={REPO_ITEMS}
      />
      <ContextualTourOverlay />
    </div>
  )
}

export const firstVisit = defineFixture({
  width: 400,
  store: { persistedUIReady: true, contextualToursSeenIds: [] },
  render: () => <RepoBarWithPullRequest />
})

export const alreadySeen = defineFixture({
  width: 400,
  store: { persistedUIReady: true, contextualToursSeenIds: ['pull-request-page'] },
  render: () => <RepoBarWithPullRequest />
})
