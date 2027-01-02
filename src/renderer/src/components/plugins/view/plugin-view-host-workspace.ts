import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { getFolderWorkspaceHostId } from '#shared/folder-workspaces/folder-workspace-host-id'
import type { PluginViewWslHost } from '#shared/plugins/view/plugin-view-protocol'
import { isWslHostRuntimeEnvironment } from '#shared/remote-runtime/host-catalog/runtime-environments'
import { pluginWslHostIdentityKey } from '#shared/plugins/workers/plugin-wsl-host-identity-key'
import { folderWorkspaceKey, parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { wslMovedRepoOfLocalWorktree } from '#shared/wsl-move/wsl-moved-project'

type Match = {
  id: string
  root: string
  hostId: ExecutionHostId
  /** The id itself names the host, as only `workspace.list` rows of a WSL host do. */
  namesHost?: boolean
}

export type PluginHostWorkspace = {
  id: string
  root: string
  hostId: ExecutionHostId
  /** The server the workspace runs on; absent on this machine and its SSH hosts. */
  serverHostId?: ExecutionHostId
}

type Refusal = { code: string; message: string; hostOff?: true }

const refusal = (code: string, message: string): Refusal => ({ code, message })

/** The key `workspace.list` names a WSL host's row by; the row's own key calls that host `local`. */
function wslIdentityKey(
  hostId: ExecutionHostId | undefined,
  row: { id: string; instanceId?: string }
): string | null {
  return (
    (hostId &&
      parseExecutionHostId(hostId)?.kind === 'runtime' &&
      pluginWslHostIdentityKey(hostId, row)) ||
    null
  )
}

function folderMatches(state: AppState): Match[] {
  return (selectFolderWorkspaces(state) ?? []).map((entry) => ({
    id: folderWorkspaceKey(entry.id),
    root: entry.folderPath,
    hostId: getFolderWorkspaceHostId(entry, state.projectGroups)
  }))
}

function matchingFolders(state: AppState, folderWorkspaceId: string): Match[] {
  const matches = folderMatches(state).filter(
    ({ id }) => id === folderWorkspaceKey(folderWorkspaceId)
  )
  const moved = state.wslMovedProjects.find(
    ({ kind, id }) => kind === 'folder' && id === folderWorkspaceId
  )
  if (!moved) {
    return matches
  }
  const destination = state.runtimeEnvironments.find(
    (entry) =>
      isWslHostRuntimeEnvironment(entry) &&
      entry.orcadDeployment.distro.toLowerCase() === moved.distro.toLowerCase()
  )
  const listed =
    destination && matches.some(({ hostId }) => hostId === toRuntimeExecutionHostId(destination.id))
  // The old row here is never the workspace, nor is another server's copy while the one it moved
  // to isn't listed. An SSH host's folder with the same id never moved.
  return matches.filter(
    ({ hostId }) =>
      hostId !== LOCAL_EXECUTION_HOST_ID &&
      (listed || parseExecutionHostId(hostId)?.kind !== 'runtime')
  )
}

function matchingWorkspaces(workspaceId: string): Match[] {
  const state = useAppStore.getState()
  const scope = parseWorkspaceKey(workspaceId)
  if (scope?.type === 'folder') {
    return matchingFolders(state, scope.folderWorkspaceId)
  }
  const identity = workspaceId.startsWith('identity:') ? workspaceId.slice(9) : null
  const folders = identity
    ? folderMatches(state).flatMap((entry) =>
        wslIdentityKey(entry.hostId, entry) === identity ? [{ ...entry, namesHost: true }] : []
      )
    : []
  if (folders.length > 0) {
    return folders
  }
  return Object.values(selectWorktreesByRepo(state))
    .flat()
    .flatMap((entry) => {
      const namesHost = identity !== null && wslIdentityKey(entry.hostId, entry) === identity
      const named = identity
        ? namesHost || entry.identity?.key === identity
        : entry.id === workspaceId
      const hostId = entry.hostId ?? LOCAL_EXECUTION_HOST_ID
      // A moved project's old row can share its key with the workspace that replaced it.
      const replaced =
        hostId === LOCAL_EXECUTION_HOST_ID &&
        wslMovedRepoOfLocalWorktree(state.wslMovedProjects, entry.id)
      return named && !replaced ? [{ id: entry.id, root: entry.path, hostId, namesHost }] : []
    })
}

/**
 * The workspace a plugin's id names in this window. A plugin never starts a distro, so one on a WSL
 * host needs main's word that the host runs: this window's status stays `ready` for a while after
 * an idle stop. `wslHosts` null: main could not tell.
 */
export function resolvePluginHostWorkspace(
  workspaceId: string,
  wslHosts: readonly PluginViewWslHost[] | null
): PluginHostWorkspace | Refusal {
  const matches = matchingWorkspaces(workspaceId)
  const notFound = refusal('workspace_not_found', `This window does not list ${workspaceId}.`)
  const [match] = matches
  if (!match) {
    return notFound
  }
  if (matches.some(({ hostId }) => hostId !== match.hostId)) {
    return refusal(
      'action_failed',
      `Workspaces on two hosts have the id ${workspaceId}; open the one you mean in Orca.`
    )
  }
  const { id, root } = match
  const host = parseExecutionHostId(match.hostId)
  if (host?.kind !== 'runtime') {
    return { id, root, hostId: match.hostId }
  }
  const wslHost = wslHosts?.find(({ environmentId }) => environmentId === host.environmentId)
  const isWslHost = useAppStore
    .getState()
    .runtimeEnvironments.some(
      (entry) => entry.id === host.environmentId && isWslHostRuntimeEnvironment(entry)
    )
  if ((isWslHost || wslHost) && !wslHost?.running) {
    return {
      ...refusal(
        'action_failed',
        'That WSL host is not running; open the workspace in Orca to start it.'
      ),
      hostOff: true
    }
  }
  return match.namesHost && !wslHost
    ? notFound
    : { id, root, hostId: host.id, serverHostId: host.id }
}
