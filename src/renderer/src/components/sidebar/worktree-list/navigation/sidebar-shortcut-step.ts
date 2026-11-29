import { useAppStore } from '@/store'
import { requestScrollToCurrentWorkspaceReveal } from '@/lib/workspace/navigation/scroll-to-current-workspace-status'
import { PROJECTS_SECTION_GROUP_KEY } from '../../../../../../shared/sidebar-list/sections/group-keys'
import { readBotsKeyboardCycleEntries } from './bots-keyboard-cycle-entries'
import { resolveCycledSidebarStop } from './sidebar-section-keyboard-cycle'
import type { resolveCycledWorkspaceRow } from './worktree-keyboard-cycle'
import type { RenderedWorkspaceRow } from './worktree-sidebar-row-preference'

/**
 * One Previous/Next workspace step over the sidebar as it shows now. A Bots row it lands on opens
 * here (after `bots.beforeOpen`) and scrolls into view without the reveal glow, so only a Projects
 * row comes back. `bots` null keeps the step in Projects, as arrows in the focused list do.
 */
export function stepSidebarWorkspace(
  args: Parameters<typeof resolveCycledWorkspaceRow>[0] & {
    bots: { beforeOpen: () => void } | null
  }
): RenderedWorkspaceRow | null {
  const { sidebarProjectsFirst, collapsedGroups } = useAppStore.getState()
  const stop = resolveCycledSidebarStop({
    ...args,
    botsEntries: args.bots ? readBotsKeyboardCycleEntries() : [],
    botsFirst: !sidebarProjectsFirst,
    projectsShown: !collapsedGroups.has(PROJECTS_SECTION_GROUP_KEY)
  })
  if (stop?.section !== 'bots' || !args.bots) {
    return stop?.section === 'projects' ? stop.row : null
  }
  // Bots rows have no preview highlight, so a held key opens each one it reaches.
  args.bots.beforeOpen()
  if (stop.entry.open()) {
    requestScrollToCurrentWorkspaceReveal({ highlight: false })
  }
  return null
}
