import { readBots } from '@/lib/bot-catalog-snapshot'
import { selectBotsEnabled } from '@/lib/bots-enabled'
import type { AppState } from '@/store/types'
import {
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import {
  getRuntimeEnvironmentIdForFolderWorkspace,
  type FolderWorkspaceRuntimeOwnerState
} from '../ownership/folder-workspace-runtime-owner'
import type { FolderWorkspaceActivationOptions } from './worktree-activation-outcome'

/** The host a folder activation is routed to: the caller's host, else the runtime it named. A folder
 *  id repeats across hosts, so the copy picked, its path check and its notice all follow this one
 *  host. Naming no runtime (null) names no host: the selected copy decides, as with no route. */
export function folderActivationRouteHostId(
  opts: FolderWorkspaceActivationOptions | undefined
): ExecutionHostId | undefined {
  if (opts?.executionHostId) {
    return opts.executionHostId
  }
  return opts?.runtimeEnvironmentId
    ? toRuntimeExecutionHostId(opts.runtimeEnvironmentId)
    : undefined
}

/** The runtime the picked copy is reached through, for its path check and its wake: always that
 *  copy's own (its runtime; on a paired web client, its server; none for this computer and desktop
 *  SSH). A caller's runtime only steered which copy was picked, so it can't send the check to
 *  another twin or skip the server a web client needs. */
export function folderActivationTransport(
  state: FolderWorkspaceRuntimeOwnerState,
  folderWorkspaceId: string,
  folderHostId: ExecutionHostId | undefined
): string | null {
  return getRuntimeEnvironmentIdForFolderWorkspace(state, folderWorkspaceId, folderHostId)
}

/** Whether this folder, on this host, is a bot's Home; with bots off a Home is a plain folder. */
export function isBotHomeOnHost(
  state: Pick<AppState, 'settings' | 'orcaProfileAuthStatus'>,
  folderWorkspaceId: string,
  host: ExecutionHostId
): boolean {
  return (
    selectBotsEnabled(state) &&
    readBots().some((bot) => bot.folderWorkspaceId === folderWorkspaceId && bot.hostId === host)
  )
}
