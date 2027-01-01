import { useAppStore } from '@/store'
import { activateWorktreeFromSidebar } from '@/lib/workspace/activation/sidebar-worktree-activation'
import { requestScrollToCurrentWorkspaceReveal } from '@/lib/workspace/navigation/scroll-to-current-workspace-status'
import { focusWindowByKey } from '@/lib/workspace/ownership/window-ownership-client'
import {
  getWorktreeExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { readBotsKeyboardCycleEntries } from './bots-keyboard-cycle-entries'
import { readStandaloneChatsKeyboardCycleEntries } from './standalone-chats-keyboard-cycle-entries'
import {
  getSidebarCycleStopIdentity,
  resolveCycledSidebarStop,
  type SidebarCycleStop
} from './sidebar-section-keyboard-cycle'
import { selectSidebarProjectsShown } from './sidebar-keyboard-cycle-state'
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
  standaloneChatEntryKey?: string
  /** Opens the row and brings it into view, as the step a key stops on does. */
  activate: () => void
}

/**
 * One Previous/Next workspace step over the sidebar as it shows now. `withBots` false keeps the
 * step in Projects, as arrows in the focused list do.
 */
export function stepSidebarWorkspace(
  args: CycleArgs & {
    withBots: boolean
    activeStandaloneChatKey?: string | null
    onFocusProjectWindow?: () => void
  }
): SidebarStepTarget | null {
  const stop = resolveSidebarStop(args, new Set())
  if (!stop) {
    return null
  }
  if (stop.section === 'project-window') {
    args.onFocusProjectWindow?.()
    void focusWindowByKey(stop.windowKey)
    return null
  }
  return toTarget(stop, args, new Set())
}

function resolveSidebarStop(
  args: CycleArgs & { withBots: boolean; activeStandaloneChatKey?: string | null },
  skipIdentities: ReadonlySet<string>
): SidebarCycleStop | null {
  const state = useAppStore.getState()
  return resolveCycledSidebarStop({
    ...args,
    botsEntries: args.withBots ? readBotsKeyboardCycleEntries() : [],
    standaloneChatEntries: args.withBots ? readStandaloneChatsKeyboardCycleEntries() : [],
    activeStandaloneChatKey: args.activeStandaloneChatKey ?? null,
    botsFirst: !state.sidebarProjectsFirst,
    projectsShown: selectSidebarProjectsShown(state),
    skipIdentities
  })
}

function toTarget(
  stop: Exclude<SidebarCycleStop, { section: 'project-window' }>,
  args: CycleArgs & {
    withBots: boolean
    activeStandaloneChatKey?: string | null
    onFocusProjectWindow?: () => void
  },
  failed: Set<string>
): SidebarStepTarget {
  if (stop.section === 'standalone-chats') {
    const { entry } = stop
    const reveal = (): void => {
      if (typeof document === 'undefined') {
        return
      }
      const escapedKey =
        typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
          ? CSS.escape(entry.entryKey)
          : entry.entryKey
      document
        .querySelector<HTMLElement>(`[data-standalone-chat-key="${escapedKey}"]`)
        ?.scrollIntoView({ block: 'nearest' })
    }
    return {
      worktreeId: entry.worktreeId,
      executionHostId: entry.executionHostId,
      row: null,
      standaloneChatEntryKey: entry.entryKey,
      reveal,
      activate: () => {
        entry.open()
        reveal()
      }
    }
  }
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
        // Reveal the opened bot even if the virtual list still needs to mount its row.
        requestScrollToCurrentWorkspaceReveal({
          highlight: false,
          keyboardBotEntryKey: entry.entryKey
        })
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
        if (next.section === 'project-window') {
          args.onFocusProjectWindow?.()
          void focusWindowByKey(next.windowKey)
          return
        }
        toTarget(next, args, failed).activate()
      }
    }
  }
}
