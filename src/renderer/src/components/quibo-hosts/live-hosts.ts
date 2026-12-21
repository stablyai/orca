import type { Repo } from '../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../shared/worktree/types'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import type { WorktreeStatus } from '../../../../shared/worktree/row-display/worktree-status-rollup'
import type { HostAgentState, HostEntry, HostOrg } from './hosts-model'

const LOCAL_HOST_ID = 'local'
const FOLDERS_ORG_ID = 'folder-workspaces'

type LiveHostsInput = {
  repos: readonly Pick<Repo, 'id' | 'displayName' | 'connectionId'>[]
  worktreesOf: (
    repoId: string
  ) => readonly Pick<Worktree, 'id' | 'displayName' | 'isArchived'>[] | undefined
  folders: readonly Pick<FolderWorkspace, 'id' | 'name' | 'connectionId'>[]
  sshTargetLabels: ReadonlyMap<string, string>
  /** Labels of removed targets, so their leftover workspaces keep a readable host name. */
  removedSshTargetLabels?: ReadonlyMap<string, string>
  /** Whether an SSH target is connected right now. */
  isSshConnected?: (targetId: string) => boolean
  /** The live agent status of a workspace, as its sidebar card shows it. */
  statusOf?: (workspaceId: string) => WorktreeStatus | undefined
}

export function hostAgentState(status: WorktreeStatus | undefined): HostAgentState {
  if (status === 'working' || status === 'monitoring') {
    return 'working'
  }
  return status === 'permission' ? 'blocked' : 'idle'
}

function hostIdOf(connectionId: string | null | undefined): string {
  return connectionId ? `ssh:${connectionId}` : LOCAL_HOST_ID
}

// Workspaces are listed whatever their kind, so folder workspaces never need a git worktree.
export function buildLiveHosts(input: LiveHostsInput): HostEntry[] {
  const stateOf = (id: string): HostAgentState => hostAgentState(input.statusOf?.(id))
  const hosts = new Map<string, HostEntry>()
  const ensureHost = (connectionId: string | null | undefined): HostEntry => {
    const id = hostIdOf(connectionId)
    let host = hosts.get(id)
    if (!host) {
      host = {
        id,
        name: connectionId
          ? (input.sshTargetLabels.get(connectionId) ??
            input.removedSshTargetLabels?.get(connectionId) ??
            connectionId)
          : 'Local',
        connection: connectionId ? 'ssh' : 'local',
        online: connectionId ? (input.isSshConnected?.(connectionId) ?? false) : true,
        owner: 'self',
        orgs: []
      }
      hosts.set(id, host)
    }
    return host
  }
  ensureHost(null)

  for (const repo of input.repos) {
    const workspaces = (input.worktreesOf(repo.id) ?? []).filter((w) => !w.isArchived)
    const org: HostOrg = {
      id: repo.id,
      name: repo.displayName,
      agents: workspaces.map((w) => ({ id: w.id, name: w.displayName, state: stateOf(w.id) }))
    }
    ensureHost(repo.connectionId).orgs.push(org)
  }

  for (const folder of input.folders) {
    const host = ensureHost(folder.connectionId)
    let org = host.orgs.find((o) => o.id === FOLDERS_ORG_ID)
    if (!org) {
      org = { id: FOLDERS_ORG_ID, name: 'Folders', agents: [] }
      host.orgs.push(org)
    }
    org.agents.push({ id: folder.id, name: folder.name, state: stateOf(folder.id) })
  }

  return [...hosts.values()]
}
