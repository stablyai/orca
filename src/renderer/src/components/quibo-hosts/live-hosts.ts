import type { Repo } from '../../../../shared/repository/repo-types'
import type { Worktree } from '../../../../shared/worktree/types'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import type { HostEntry, HostOrg } from './hosts-model'

const LOCAL_HOST_ID = 'local'
const FOLDERS_ORG_ID = 'folder-workspaces'

type LiveHostsInput = {
  repos: readonly Repo[]
  worktreesByRepo: Record<string, readonly Worktree[] | undefined>
  folderWorkspaces: readonly FolderWorkspace[]
  sshTargetLabels: ReadonlyMap<string, string>
}

function hostIdOf(connectionId: string | null | undefined): string {
  return connectionId ? `ssh:${connectionId}` : LOCAL_HOST_ID
}

// Workspaces are listed whatever their kind, so folder workspaces never need a git worktree.
export function buildLiveHosts(input: LiveHostsInput): HostEntry[] {
  const hosts = new Map<string, HostEntry>()
  const ensureHost = (connectionId: string | null | undefined): HostEntry => {
    const id = hostIdOf(connectionId)
    let host = hosts.get(id)
    if (!host) {
      host = {
        id,
        name: connectionId ? (input.sshTargetLabels.get(connectionId) ?? connectionId) : 'Local',
        connection: connectionId ? 'tailscale' : 'local',
        online: true,
        owner: 'self',
        orgs: []
      }
      hosts.set(id, host)
    }
    return host
  }
  ensureHost(null)

  for (const repo of input.repos) {
    const workspaces = (input.worktreesByRepo[repo.id] ?? []).filter((w) => !w.isArchived)
    const org: HostOrg = {
      id: repo.id,
      name: repo.displayName,
      agents: workspaces.map((w) => ({ id: w.id, name: w.displayName, state: 'idle' }))
    }
    ensureHost(repo.connectionId).orgs.push(org)
  }

  for (const folder of input.folderWorkspaces) {
    const host = ensureHost(folder.connectionId)
    let org = host.orgs.find((o) => o.id === FOLDERS_ORG_ID)
    if (!org) {
      org = { id: FOLDERS_ORG_ID, name: 'Folders', agents: [] }
      host.orgs.push(org)
    }
    org.agents.push({ id: folder.id, name: folder.name, state: 'idle' })
  }

  return [...hosts.values()]
}
