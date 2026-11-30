// The one place that enters and leaves a teammate's workspace as this window's active workspace.
// Every way in or out comes through here, by name:
//   in:  'people-row'  a teammate's row in the People panel
//        'row-menu'    View tabs in that row's context menu
//   out: 'pick-self'   your own row in the People panel
//        'back'        the viewing row's Back button
//        'escape'      Esc while a teammate's workspace is active
//        'agent-row'   the agent's row in the left sidebar
//        'list-gone'   the host refused or ended their list (access removed, an older host)
// Restart: none. Viewing is never persisted; `teammateViewReturnTarget` lives in memory only and
// session serialization rewrites active selection back to the owner's workspace.
import { useSyncExternalStore } from 'react'
import { useAppStore } from '@/store'
import { SESSION_TABS_PERSON_LIST_RUNTIME_CAPABILITY } from '../../../../shared/remote-runtime/protocol/session-tabs-runtime-capabilities'
import {
  homeOfPersonWorkspace,
  isPersonWorkspaceKey,
  personWorkspaceKey
} from '../../../../shared/workspace/identity/person-workspace-key'
import type { Bot } from '../../../../shared/bot-types'
import {
  readLocalRuntimeCapabilities,
  readLocalRuntimeCapabilitiesOrUnknown,
  subscribeLocalRuntimeCapabilityObservation
} from '../hosts/capabilities/local-runtime-capabilities'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { noteTeammateWorkspaceShown } from './teammate-tab-changes'
import { settleViewedTeammateEdits } from './teammate-view-close'

export type TeammateViewEntry = 'people-row' | 'row-menu'
export type TeammateViewExit = 'pick-self' | 'back' | 'escape' | 'agent-row' | 'list-gone'

/** Whether this window can show a teammate's workspace for an agent: only the owner's window on
 *  the host that runs it, and only a host that serves another person's list by name. An older host
 *  would answer with the owner's own list instead, so nothing is offered there. */
export function canViewTeammates(bot: Pick<Bot, 'hostId' | 'shareViewer'>): boolean {
  return (
    bot.hostId === LOCAL_EXECUTION_HOST_ID &&
    bot.shareViewer === undefined &&
    (readLocalRuntimeCapabilitiesOrUnknown()?.includes(
      SESSION_TABS_PERSON_LIST_RUNTIME_CAPABILITY
    ) ??
      // Not probed yet: this window's own host is its own build, so it serves them.
      true)
  )
}

/** Opening a view waits for the host to have said it serves another person's list. */
function hostServesTeammateLists(): boolean {
  return readLocalRuntimeCapabilities().includes(SESSION_TABS_PERSON_LIST_RUNTIME_CAPABILITY)
}

/** `canViewTeammates`, re-read when this host's capabilities become known. */
export function useCanViewTeammates(bot: Pick<Bot, 'hostId' | 'shareViewer'> | null): boolean {
  return useSyncExternalStore(subscribeLocalRuntimeCapabilityObservation, () =>
    bot ? canViewTeammates(bot) : false
  )
}

/** Makes `accountId`'s workspace the active workspace, remembering the owner's workspace to return to. */
export function viewTeammateWorkspace(
  bot: Pick<Bot, 'id' | 'hostId' | 'folderWorkspaceId' | 'shareViewer'>,
  accountId: string,
  _entry: TeammateViewEntry
): void {
  if (!canViewTeammates(bot) || !hostServesTeammateLists()) {
    return
  }
  const view = personWorkspaceKey({
    folderWorkspaceId: bot.folderWorkspaceId,
    botId: bot.id,
    accountId
  })
  const state = useAppStore.getState()
  if (state.activeWorktreeId === view) {
    return
  }
  const show = (): void => {
    const current = useAppStore.getState()
    // Switching teammate A -> teammate B preserves the owner's original workspace as the return target.
    const returnTarget =
      current.activeWorktreeId && !isPersonWorkspaceKey(current.activeWorktreeId)
        ? {
            worktreeId: current.activeWorktreeId,
            workspaceKey: current.activeWorkspaceKey,
            executionHostId: current.activeWorkspaceExecutionHostId,
            activeRepoId: current.activeRepoId
          }
        : current.teammateViewReturnTarget
    current.setTeammateViewReturnTarget(returnTarget)
    current.setActiveWorktree(view, LOCAL_EXECUTION_HOST_ID)
    noteTeammateWorkspaceShown(view)
  }
  if (state.activeWorktreeId && isPersonWorkspaceKey(state.activeWorktreeId)) {
    settleViewedTeammateEdits(state.activeWorktreeId, show)
  } else {
    show()
  }
}

/** Restores the owner's previous workspace (or the viewed teammate's Home fallback). */
export function endTeammateView(
  homeOrView: string,
  exit: TeammateViewExit,
  onLeft?: () => void
): void {
  const state = useAppStore.getState()
  const active = state.activeWorktreeId
  if (!active || !isPersonWorkspaceKey(active)) {
    return
  }
  const activeHome = homeOfPersonWorkspace(active)
  if (active !== homeOrView && activeHome !== homeOrView) {
    return
  }
  const leave = (): void => {
    const current = useAppStore.getState()
    const target = current.teammateViewReturnTarget
    const useHome = (exit === 'agent-row' || exit === 'pick-self') && activeHome !== null
    const worktreeId = useHome ? activeHome : (target?.worktreeId ?? activeHome)
    const executionHostId =
      useHome && target?.worktreeId !== activeHome
        ? LOCAL_EXECUTION_HOST_ID
        : (target?.executionHostId ?? LOCAL_EXECUTION_HOST_ID)
    const matchedTarget = target && target.worktreeId === worktreeId ? target : null
    current.setTeammateViewReturnTarget(null)
    if (!worktreeId) {
      return
    }
    current.setActiveWorktree(worktreeId, executionHostId, {
      skipActivationSpawn: true,
      ...(matchedTarget
        ? {
            stateTransition: () => ({
              activate: true,
              patch: { activeRepoId: matchedTarget.activeRepoId }
            })
          }
        : {})
    })
    onLeft?.()
  }
  // A list that is gone takes their open files with it; there is nothing left to save them to.
  if (exit === 'list-gone') {
    leave()
  } else {
    settleViewedTeammateEdits(active, leave)
  }
}
