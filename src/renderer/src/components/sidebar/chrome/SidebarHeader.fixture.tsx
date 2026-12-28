import { useState } from 'react'
import { createPortal } from 'react-dom'
import { defineFixture } from '@/component-fixtures/component-fixture'
import { SidebarActivityBadge } from '@/components/activity/sidebar/sidebar-activity-badge'
import { PROJECTS_SECTION_GROUP_KEY } from '../../../../../shared/sidebar-list/sections/group-keys'
import { ProjectsCollapseAllButton } from '../worktree-list/controls/ProjectsCollapseAllButton'
import SidebarHeader from './SidebarHeader'

// Default and minimum sidebar widths.
const WIDTHS = [280, 220]

function Header({ width }: { width: number }): React.JSX.Element {
  const [collapseSlot, setCollapseSlot] = useState<HTMLDivElement | null>(null)
  const [badgeSlot, setBadgeSlot] = useState<HTMLSpanElement | null>(null)
  return (
    <div data-fixture-width={width} className="bg-worktree-sidebar pb-2" style={{ width }}>
      <SidebarHeader
        collapsible
        onWorkspaceBoardMenuOpenChange={() => {}}
        projectsCollapseTarget={setCollapseSlot}
        activityBadgeTarget={setBadgeSlot}
      />
      {collapseSlot
        ? createPortal(
            <ProjectsCollapseAllButton allCollapsed={false} onToggle={() => {}} />,
            collapseSlot
          )
        : null}
      {badgeSlot
        ? createPortal(
            <SidebarActivityBadge summary="Needs you: 1" counts={{ attention: 1, working: 0 }} />,
            badgeSlot
          )
        : null}
    </div>
  )
}

function projectsHeader(folded: boolean) {
  return defineFixture({
    width: 312,
    store: {
      groupBy: 'repo',
      sidebarBody: 'workspaces',
      collapsedGroups: new Set(folded ? [PROJECTS_SECTION_GROUP_KEY] : [])
    },
    render: () => (
      <div className="flex flex-col gap-2">
        {WIDTHS.map((width) => (
          <Header key={width} width={width} />
        ))}
      </div>
    )
  })
}

/** Hover or tab into a heading to reveal the overlaid controls. */
export const folded = projectsHeader(true)
export const open = projectsHeader(false)
