import {
  deriveRepoSlug,
  type PasteRepoCandidate
} from '../../source-selection/smart-source-paste-intent'
import {
  getRepoExecutionHostId,
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../src/shared/execution-host/execution-host'
import type { HostProjectGroup } from '../../../project-admission/use-host-project-groups'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import type { MobileWorkspaceRepo } from '../forms/new-worktree-modal-types'

/** The server a repo runs on; undefined for the desktop's own (local, SSH, folder). */
export function serverOf(repo: MobileWorkspaceRepo): `runtime:${string}` | undefined {
  const host = parseExecutionHostId(getRepoExecutionHostId(repo))
  return host?.kind === 'runtime' ? host.id : undefined
}

/** The computer the form talks to: a picked group's, else the picked repo's; settings and accounts stay on the desktop. */
export function resolveFormHost(args: {
  group: HostProjectGroup | null
  selectedRepo: MobileWorkspaceRepo | null
  serverClients: ReadonlyMap<ExecutionHostId, RpcClient> | undefined
  desktopClient: RpcClient | null
}): {
  repoServer: ExecutionHostId | undefined
  executionHostId: ExecutionHostId
  client: RpcClient | null
} {
  if (args.group) {
    const repoServer = args.group.host.executionHost
    return { repoServer, executionHostId: repoServer ?? 'local', client: args.group.host.client }
  }
  const repoServer = args.selectedRepo ? serverOf(args.selectedRepo) : undefined
  return {
    repoServer,
    executionHostId: args.selectedRepo ? getRepoExecutionHostId(args.selectedRepo) : 'local',
    client: repoServer ? (args.serverClients?.get(repoServer) ?? null) : args.desktopClient
  }
}

// A pasted source can only switch to another repo served by this client.
export function formHostRepos(
  repos: readonly MobileWorkspaceRepo[],
  server: ExecutionHostId | undefined
) {
  const hostRepos = repos.filter((repo) => serverOf(repo) === server)
  const pasteRepos: PasteRepoCandidate[] = hostRepos.map((repo) => ({
    id: repo.id,
    displayName: repo.displayName,
    slug: deriveRepoSlug(repo)
  }))
  return { hostRepos, pasteRepos }
}
