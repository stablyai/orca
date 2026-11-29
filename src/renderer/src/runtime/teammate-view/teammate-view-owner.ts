// The one place that decides whose workspace a shared agent's Home shows in this window. Every way
// in or out comes through here, by name:
//   in:  'people-row'  a teammate's row in the People panel
//        'row-menu'    View tabs in that row's context menu
//   out: 'pick-self'   your own row in the People panel
//        'back'        the viewing row's Back button
//        'escape'      Esc while a teammate's workspace shows
//        'agent-row'   the agent's row in the left sidebar
//        'list-gone'   the host refused or ended their list (access removed, an older host)
// Restart: none. The view lives in memory only (`teammateViewByHome`), so a restart always opens
// the owner's own tabs, exactly as they were saved.
import { useSyncExternalStore } from 'react'
import { useAppStore } from '@/store'
import { SESSION_TABS_PERSON_LIST_RUNTIME_CAPABILITY } from '../../../../shared/remote-runtime/protocol/session-tabs-runtime-capabilities'
import {
  folderWorkspaceKey,
  parseWorkspaceKey
} from '../../../../shared/workspace/identity/workspace-scope'
import { personWorkspaceKey } from '../../../../shared/workspace/identity/person-workspace-key'
import type { Bot } from '../../../../shared/bot-types'
import {
  readLocalRuntimeCapabilities,
  readLocalRuntimeCapabilitiesOrUnknown,
  subscribeLocalRuntimeCapabilityObservation
} from '../hosts/capabilities/local-runtime-capabilities'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import { noteTeammateWorkspaceShown } from './teammate-tab-changes'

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

/** Shows `accountId`'s workspace in place of the agent's Home. */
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
  useAppStore.getState().setTeammateView(folderWorkspaceKey(bot.folderWorkspaceId), view)
  noteTeammateWorkspaceShown(view)
}

/** The Home shows the owner's own tabs again, exactly as they were left. */
export function endTeammateView(home: string, _exit: TeammateViewExit): void {
  if (parseWorkspaceKey(home)?.type !== 'folder') {
    return
  }
  useAppStore.getState().setTeammateView(home, null)
}
