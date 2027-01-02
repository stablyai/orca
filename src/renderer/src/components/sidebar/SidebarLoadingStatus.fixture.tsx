import { defineFixture } from '../../component-fixtures/component-fixture'
import { ThreadCard } from './threads/ThreadCard'
import { THREADS } from '../activity/sidebar/activity-inbox-v1-data-fixture'
import SidebarHeader from './chrome/SidebarHeader'
import { SidebarLoadingStatus } from './SidebarLoadingStatus'
import { SidebarSectionHeader } from './SidebarSectionHeader'

export const sections = defineFixture({
  width: 280,
  store: { sidebarBody: 'workspaces', collapsedGroups: new Set<string>() },
  // Past the delay, with the highlight partway over the words.
  interact: () => new Promise((resolve) => setTimeout(resolve, 1200)),
  render: () => (
    <div className="flex flex-col bg-worktree-sidebar pb-4 text-worktree-sidebar-foreground">
      <SidebarHeader onWorkspaceBoardMenuOpenChange={() => {}} collapsible />
      <SidebarLoadingStatus section="workspaces" />
      <SidebarSectionHeader title="Threads" sectionId="threads" actions={null} />
      <SidebarLoadingStatus section="threads" />
      <ThreadCard thread={THREADS[0]} selected={false} open={() => {}} />
    </div>
  )
})
