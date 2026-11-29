import { readBots } from '@/lib/bot-catalog-snapshot'
import { selectBotsEnabled } from '@/lib/bots-enabled'
import type { AppState } from '@/store/types'
import {
  parseExecutionHostId,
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

/** The runtime the picked copy is reached through, for its path check and its wake. The caller's
 *  runtime is used only when it fits that copy's host: its own runtime, or none (this computer,
 *  and SSH on desktop) for a copy that isn't on a runtime. Otherwise the copy's own wins, so a
 *  conflicting pair never checks a twin on another host. */
export function folderActivationTransport(
  state: FolderWorkspaceRuntimeOwnerState,
  folderWorkspaceId: string,
  folderHostId: ExecutionHostId,
  opts: FolderWorkspaceActivationOptions | undefined
): string | null {
  const own = getRuntimeEnvironmentIdForFolderWorkspace(state, folderWorkspaceId, folderHostId)
  if (!opts || !('runtimeEnvironmentId' in opts)) {
    return own
  }
  const requested = opts.runtimeEnvironmentId ?? null
  const host = parseExecutionHostId(folderHostId)
  const fits =
    host?.kind === 'runtime'
      ? requested === host.environmentId
      : requested === null || requested === own
  return fits ? requested : own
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
