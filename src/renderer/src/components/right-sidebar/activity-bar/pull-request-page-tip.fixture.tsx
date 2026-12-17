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

// Throws if the title wraps or spills out of the card.
async function expectTitleOnOneLineInsideCard(): Promise<void> {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    const panel = document.querySelector('[data-contextual-tour-panel="pull-request-page"]')
    const title = panel?.querySelector('h2')
    if (panel && title && getComputedStyle(panel).visibility !== 'hidden') {
      const text = document.createRange()
      text.selectNodeContents(title)
      const lines = text.getClientRects().length
      const { right, bottom } = text.getBoundingClientRect()
      const card = panel.getBoundingClientRect()
      if (lines !== 1 || right > card.right || bottom > card.bottom) {
        throw new Error(`PR view tip title does not fit the card on one line (${lines} lines)`)
      }
      return
    }
    await new Promise((resolve) => requestAnimationFrame(resolve))
  }
  throw new Error('PR view tip did not render')
}

export const firstVisit = defineFixture({
  width: 400,
  store: { persistedUIReady: true, contextualToursSeenIds: [] },
  render: () => <RepoBarWithPullRequest />,
  interact: expectTitleOnOneLineInsideCard
})

export const alreadySeen = defineFixture({
  width: 400,
  store: { persistedUIReady: true, contextualToursSeenIds: ['pull-request-page'] },
  render: () => <RepoBarWithPullRequest />
})
