import { useAppStore } from '@/store'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import {
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { getFolderWorkspaceHostId } from '#shared/folder-workspaces/folder-workspace-host-id'
import type { PluginViewWslHost } from '#shared/plugins/view/plugin-view-protocol'
import { isWslHostRuntimeEnvironment } from '#shared/remote-runtime/host-catalog/runtime-environments'
import { parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { canonicalWorktreeIdentity } from '#shared/worktree/identity'
import type { Worktree } from '#shared/worktree/types'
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
  /** The server the workspace runs on; absent on this machine and its SSH hosts. */
  serverHostId?: ExecutionHostId
}

type Refusal = { code: string; message: string }

const refusal = (code: string, message: string): Refusal => ({ code, message })

/** The key `workspace.list` names a WSL host's row by; the row's own key calls that host `local`. */
function wslIdentityKey(entry: Worktree): string | null {
  return entry.instanceId && entry.hostId && parseExecutionHostId(entry.hostId)?.kind === 'runtime'
    ? canonicalWorktreeIdentity({
        worktreeId: entry.id,
        executionHostId: entry.hostId,
        instanceId: entry.instanceId
      })
    : null
}

function matchingWorkspaces(workspaceId: string): Match[] {
  const state = useAppStore.getState()
  const scope = parseWorkspaceKey(workspaceId)
  if (scope?.type === 'folder') {
    return (selectFolderWorkspaces(state) ?? [])
      .filter((entry) => entry.id === scope.folderWorkspaceId)
      .map((entry) => ({
        id: workspaceId,
        root: entry.folderPath,
        hostId: getFolderWorkspaceHostId(entry, state.projectGroups)
      }))
      .filter(
        // The desktop can keep a moved folder's old row, which has the same id as the host's.
        ({ hostId }) =>
          parseExecutionHostId(hostId)?.kind === 'runtime' ||
          !state.wslMovedProjects.some(
            ({ kind, id }) => kind === 'folder' && id === scope.folderWorkspaceId
          )
      )
  }
  const identity = workspaceId.startsWith('identity:') ? workspaceId.slice(9) : null
  return Object.values(selectWorktreesByRepo(state))
    .flat()
    .flatMap((entry) => {
      const namesHost = identity !== null && wslIdentityKey(entry) === identity
      const named = identity
        ? namesHost || entry.identity?.key === identity
        : entry.id === workspaceId
      const hostId = entry.hostId ?? LOCAL_EXECUTION_HOST_ID
      // A moved project's old row can share its key with the workspace that replaced it.
      const replaced =
        parseExecutionHostId(hostId)?.kind !== 'runtime' &&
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
    return { id, root }
  }
  const wslHost = wslHosts?.find(({ environmentId }) => environmentId === host.environmentId)
  const isWslHost = useAppStore
    .getState()
    .runtimeEnvironments.some(
      (entry) => entry.id === host.environmentId && isWslHostRuntimeEnvironment(entry)
    )
  if ((isWslHost || wslHost) && !wslHost?.running) {
    return refusal(
      'action_failed',
      'That WSL host is not running; open the workspace in Orca to start it.'
    )
  }
  return match.namesHost && !wslHost ? notFound : { id, root, serverHostId: host.id }
}
