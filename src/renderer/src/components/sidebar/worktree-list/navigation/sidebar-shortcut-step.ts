import { useAppStore } from '@/store'
import { activateWorktreeFromSidebar } from '@/lib/workspace/activation/sidebar-worktree-activation'
import { requestScrollToCurrentWorkspaceReveal } from '@/lib/workspace/navigation/scroll-to-current-workspace-status'
import {
  getWorktreeExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { PROJECTS_SECTION_GROUP_KEY } from '../../../../../../shared/sidebar-list/sections/group-keys'
import { composeWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import { readBotsKeyboardCycleEntries, readBotsSectionShown } from './bots-keyboard-cycle-entries'
import { resolveCycledSidebarStop, type SidebarCycleStop } from './sidebar-section-keyboard-cycle'
import type { resolveCycledWorkspaceRow } from './worktree-keyboard-cycle'
import type { RenderedWorkspaceRow } from './worktree-sidebar-row-preference'

type CycleArgs = Parameters<typeof resolveCycledWorkspaceRow>[0]

/** Where one Previous/Next workspace step lands. Nothing opens until `activate`, so a held key
 *  can preview Bots rows as it does Projects rows and open only the one it stops on. */
export type SidebarStepTarget = {
  worktreeId: string
  executionHostId: ExecutionHostId
  /** The Projects row, for its highlight and list selection; null for a Bots row. */
  row: RenderedWorkspaceRow | null
  /** Scrolls the Projects list to the row; a Bots row scrolls once it opens. */
  reveal: () => void
  activate: () => void
}

/**
 * One Previous/Next workspace step over the sidebar as it shows now. `withBots` false keeps the
 * step in Projects, as arrows in the focused list do.
 */
export function stepSidebarWorkspace(
  args: CycleArgs & { withBots: boolean }
): SidebarStepTarget | null {
  const stop = resolveSidebarStop(args)
  return stop ? toTarget(stop, args, new Set()) : null
}

function resolveSidebarStop(args: CycleArgs & { withBots: boolean }): SidebarCycleStop | null {
  const { sidebarProjectsFirst, collapsedGroups } = useAppStore.getState()
  return resolveCycledSidebarStop({
    ...args,
    botsEntries: args.withBots ? readBotsKeyboardCycleEntries() : [],
    botsFirst: !sidebarProjectsFirst,
    // Projects folds only while Bots shows; with Bots off a kept fold doesn't hide it.
    projectsShown: !(readBotsSectionShown() && collapsedGroups.has(PROJECTS_SECTION_GROUP_KEY))
  })
}

function toTarget(
  stop: SidebarCycleStop,
  args: CycleArgs & { withBots: boolean },
  failed: Set<string>
): SidebarStepTarget {
  if (stop.section === 'projects') {
    const { row } = stop
    const executionHostId = getWorktreeExecutionHostId(row.worktree, row.repo)
    return {
      worktreeId: row.worktree.id,
      executionHostId,
      row,
      reveal: () =>
        useAppStore.getState().revealWorktreeInSidebar(row.worktree.id, {
          behavior: 'auto',
          executionHostId,
          rowKey: row.rowKey
        }),
      activate: () =>
        void activateWorktreeFromSidebar(row.worktree.id, executionHostId, {
          revealInSidebar: false
        })
    }
  }
  const { entry } = stop
  return {
    worktreeId: entry.worktreeId,
    executionHostId: entry.executionHostId,
    row: null,
    reveal: () => {},
    activate: () => {
      if (entry.open()) {
        requestScrollToCurrentWorkspaceReveal({ highlight: false })
        return
      }
      // A home that can't open yet must not swallow the press: the next would land on it again.
      failed.add(composeWorktreeHostIdentity(entry.executionHostId, entry.worktreeId))
      const next = resolveSidebarStop({
        ...args,
        activeWorktreeId: entry.worktreeId,
        activeWorkspaceExecutionHostId: entry.executionHostId
      })
      if (!next || failed.has(stopIdentity(next))) {
        return
      }
      const target = toTarget(next, args, failed)
      target.activate()
      target.reveal()
    }
  }
}

function stopIdentity(stop: SidebarCycleStop): string {
  return stop.section === 'bots'
    ? composeWorktreeHostIdentity(stop.entry.executionHostId, stop.entry.worktreeId)
    : composeWorktreeHostIdentity(
        getWorktreeExecutionHostId(stop.row.worktree, stop.row.repo),
        stop.row.worktree.id
      )
}
