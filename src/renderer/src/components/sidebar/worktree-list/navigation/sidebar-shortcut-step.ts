import { useAppStore } from '@/store'
import { activateWorktreeFromSidebar } from '@/lib/workspace/activation/sidebar-worktree-activation'
import { requestScrollToCurrentWorkspaceReveal } from '@/lib/workspace/navigation/scroll-to-current-workspace-status'
import {
  getWorktreeExecutionHostId,
  type ExecutionHostId
} from '../../../../../../shared/execution-host/execution-host'
import { PROJECTS_SECTION_GROUP_KEY } from '../../../../../../shared/sidebar-list/sections/group-keys'
import { readBotsKeyboardCycleEntries } from './bots-keyboard-cycle-entries'
import {
  getSidebarCycleStopIdentity,
  resolveCycledSidebarStop,
  type SidebarCycleStop
} from './sidebar-section-keyboard-cycle'
import { selectSidebarBotsShown } from './sidebar-keyboard-cycle-state'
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
  /** Scrolls a Projects row during preview. Bots reveals its preview after mounting the row. */
  reveal?: () => void
  botEntryKey?: string
  /** Opens the row and brings it into view, as the step a key stops on does. */
  activate: () => void
}

/**
 * One Previous/Next workspace step over the sidebar as it shows now. `withBots` false keeps the
 * step in Projects, as arrows in the focused list do.
 */
export function stepSidebarWorkspace(
  args: CycleArgs & { withBots: boolean }
): SidebarStepTarget | null {
  const stop = resolveSidebarStop(args, new Set())
  return stop ? toTarget(stop, args, new Set()) : null
}

function resolveSidebarStop(
  args: CycleArgs & { withBots: boolean },
  skipIdentities: ReadonlySet<string>
): SidebarCycleStop | null {
  const state = useAppStore.getState()
  return resolveCycledSidebarStop({
    ...args,
    botsEntries: args.withBots ? readBotsKeyboardCycleEntries() : [],
    botsFirst: !state.sidebarProjectsFirst,
    // From the store, not the lazy Bots section: a fold must hold before that section first mounts.
    projectsShown: !(
      selectSidebarBotsShown(state) && state.collapsedGroups.has(PROJECTS_SECTION_GROUP_KEY)
    ),
    skipIdentities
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
    const reveal = (): void =>
      useAppStore.getState().revealWorktreeInSidebar(row.worktree.id, {
        behavior: 'auto',
        executionHostId,
        rowKey: row.rowKey
      })
    return {
      worktreeId: row.worktree.id,
      executionHostId,
      row,
      reveal,
      activate: () => {
        void activateWorktreeFromSidebar(row.worktree.id, executionHostId, {
          revealInSidebar: false
        })
        reveal()
      }
    }
  }
  const { entry } = stop
  return {
    worktreeId: entry.worktreeId,
    executionHostId: entry.executionHostId,
    row: null,
    botEntryKey: entry.entryKey,
    activate: () => {
      if (entry.open()) {
        // The Bots section's own reveal of what is in front: unlike a preview's one-frame jump, it
        // waits for a row the virtual list is still mounting.
        requestScrollToCurrentWorkspaceReveal({ highlight: false })
        return
      }
      // A row that can't open yet must not swallow the press: the next would land on it again.
      failed.add(getSidebarCycleStopIdentity(stop))
      const next = resolveSidebarStop(
        {
          ...args,
          activeWorktreeId: entry.worktreeId,
          activeWorkspaceExecutionHostId: entry.executionHostId
        },
        failed
      )
      if (next) {
        toTarget(next, args, failed).activate()
      }
    }
  }
}
