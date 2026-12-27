/**
 * What this window showed when a project move paused it. A move that then ends here with its distro
 * still running gives it back without a click; the saved session's focus can lag a window that is
 * still starting, and knows only one window.
 */
import { useAppStore } from '@/store/index'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import {
  captureWorkspaceSelection,
  restoreWorkspaceSelection,
  type WorkspaceSelection
} from '@/lib/workspace/ownership/active-workspace-host'
import { isWorkspaceOwnedByThisWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { runAsAutomaticWorkspaceOpen } from '@/lib/workspace/activation/automatic-workspace-open'
import { activateAndRevealWorkspace } from '@/lib/workspace/activation/worktree-activation'
import { resumeSleepingAgentSessionsForWorktree } from '@/lib/agent-session/resume/resume-sleeping-agent-session'
import { clearPaneSpawnDeferral } from '@/lib/agent-session/resume/pane-spawn-deferral-registry'
import { markWorktreeTabsForActivationSpawn } from '@/store/slices/tabs/worktree-terminal-tab-respawn'
import { tabHasLivePty } from '../../../../../shared/workspace-layout/terminal-surfaces/tab-has-live-pty'
import { wasLastSleptByUser } from './workspace-sleep-cause'
import { clearPaneSleepingInView, isPaneSleepingInView } from './worktree-sleep-intent'

let selection: WorkspaceSelection | null = null
/** Tab windows keep showing what sleeps: by workspace and tab, the panes the pause stopped. */
const panesInView = new Map<string, Map<string, readonly string[]>>()

/** Each pause attempt asks; a later one finds nothing selected and keeps the first answer. */
export function noteViewBeforeMovePause(workspaceIds: ReadonlySet<string>): void {
  const current = captureWorkspaceSelection(useAppStore.getState())
  if (current.worktreeId && workspaceIds.has(current.worktreeId)) {
    selection = current
  }
}

export function notePanesPausedInView(
  workspaceId: string,
  paneKeysByTabId: ReadonlyMap<string, readonly string[]>
): void {
  const paused = panesInView.get(workspaceId) ?? new Map<string, readonly string[]>()
  for (const [tabId, paneKeys] of paneKeysByTabId) {
    paused.set(tabId, [...(paused.get(tabId) ?? []), ...paneKeys])
  }
  panesInView.set(workspaceId, paused)
}

export function forgetViewBeforeMovePause(workspaceIds: Iterable<string>): void {
  for (const id of workspaceIds) {
    panesInView.delete(id)
    if (selection?.worktreeId === id) {
      selection = null
    }
  }
}

export function restoreViewAfterMovePause(workspaceIds: readonly string[]): void {
  const shown = selection
  const panes = workspaceIds.flatMap((id) => {
    const paused = panesInView.get(id)
    return paused && !wasLastSleptByUser(id) ? [[id, paused] as const] : []
  })
  forgetViewBeforeMovePause(workspaceIds)
  if (shown?.worktreeId && workspaceIds.includes(shown.worktreeId)) {
    reselect(shown.worktreeId, shown)
  }
  panes.forEach(([id, paused]) => wakePanesInView(id, paused))
}

function reselect(workspaceId: string, shown: WorkspaceSelection): void {
  const state = useAppStore.getState()
  if (
    state.activeWorktreeId !== null ||
    wasLastSleptByUser(workspaceId) ||
    !isWorkspaceOwnedByThisWindow(workspaceId, shown.executionHostId ?? LOCAL_EXECUTION_HOST_ID)
  ) {
    return
  }
  runAsAutomaticWorkspaceOpen(() => {
    if (state.activeView === 'terminal') {
      activateAndRevealWorkspace(workspaceId, {
        revealInSidebar: false,
        ...(shown.executionHostId ? { executionHostId: shown.executionHostId } : {})
      })
      return
    }
    // Behind Settings or another page: back as it was, without leaving that page.
    restoreWorkspaceSelection(state, shown)
    resumeSleepingAgentSessionsForWorktree(workspaceId)
  })
}

function wakePanesInView(
  workspaceId: string,
  paneKeysByTabId: ReadonlyMap<string, readonly string[]>
): void {
  const asleep = new Set<string>()
  for (const [tabId, paneKeys] of paneKeysByTabId) {
    for (const paneKey of paneKeys.filter(isPaneSleepingInView)) {
      clearPaneSleepingInView(paneKey)
      clearPaneSpawnDeferral(paneKey)
      asleep.add(tabId)
    }
  }
  if (asleep.size > 0) {
    useAppStore.setState((current) =>
      markWorktreeTabsForActivationSpawn(current, workspaceId, {
        isWakeable: (tab) => asleep.has(tab.id) && !tabHasLivePty(current.ptyIdsByTabId, tab.id),
        bumpGeneration: true
      })
    )
  }
}
