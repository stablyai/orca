import type {
  WorkspacePortHostKillRequest,
  WorkspacePortHostScanResult,
  WorkspacePortKillRequest,
  WorkspacePortKillResult,
  WorkspacePortProbe,
  WorkspacePortScanResult
} from '#shared/workspace/ports/workspace-ports'
import {
  filterWorkspacePortProbes,
  killWorkspacePort,
  scanWorkspacePortProbes
} from '../../../ports/workspace-port-ownership'
import {
  killWorkspacePortOnExecutionHost,
  scanWorkspacePortsOnExecutionHost,
  type WorkspacePortExecutionHostDeps
} from '../../../ports/workspace-port-execution-host'
import { resolveWorktreeHostRouting } from '../catalog/worktree-launch-host-repo'
import { createRepoRowExecutionHostLookup } from '#shared/execution-host/worktree-execution-host-resolution'
import {
  isRepoOnCatalogHost,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import type { ResolvedWorktree } from '../catalog/runtime-worktree-path-identity'
import type { RuntimeStore } from '../../construction/runtime-store-contract'

export type RuntimeWorkspacePortHost = {
  requireStore(): RuntimeStore
  listResolvedWorktrees(): Promise<ResolvedWorktree[]>
  resolveRuntimeFileTarget(selector: string): Promise<{ executionHostId: ExecutionHostId }>
}

export class RuntimeWorkspacePortCommands {
  constructor(private readonly host: RuntimeWorkspacePortHost) {}

  async scan(repoId?: string, background = false): Promise<WorkspacePortScanResult> {
    return scanWorkspacePortProbes(() => this.probes(repoId), {
      background,
      repoId
    })
  }

  async kill(args: WorkspacePortKillRequest): Promise<WorkspacePortKillResult> {
    return killWorkspacePort(this.host.requireStore(), args, () => this.probes())
  }

  // Why the workspace, not a client-named host: this server resolves where the workspace runs.
  async scanOnHost(worktreeSelector: string): Promise<WorkspacePortHostScanResult> {
    const { executionHostId } = await this.host.resolveRuntimeFileTarget(worktreeSelector)
    return scanWorkspacePortsOnExecutionHost(executionHostId, this.hostDeps())
  }

  async killOnHost(args: WorkspacePortHostKillRequest): Promise<WorkspacePortKillResult> {
    const { executionHostId } = await this.host.resolveRuntimeFileTarget(args.worktree)
    return killWorkspacePortOnExecutionHost(executionHostId, args, {
      ...this.hostDeps(),
      store: this.host.requireStore()
    })
  }

  private hostDeps(): WorkspacePortExecutionHostDeps {
    return {
      getLocalProbes: () => this.probes()
    }
  }

  // Authorize RPC port probes from host-owned workspace paths, never client-supplied paths.
  private async probes(repoId?: string): Promise<WorkspacePortProbe[]> {
    const worktrees = await this.host.listResolvedWorktrees()
    const repos = this.host.requireStore().getRepos()
    const lookup = createRepoRowExecutionHostLookup(repos)
    return filterWorkspacePortProbes(
      worktrees.map((worktree) => {
        // Resolve executionHostId too: remote SSH paths must never authorize local listeners.
        const routing = resolveWorktreeHostRouting(repos, worktree, lookup)
        return {
          id: worktree.id,
          hostId: worktree.hostId,
          instanceId: worktree.instanceId,
          repoId: worktree.repoId,
          displayName: worktree.displayName,
          path: worktree.taskFolderRoot?.trim() || worktree.git.path,
          checkoutPath: worktree.git.path,
          runsHere:
            routing.kind === 'resolved' &&
            routing.hostId === LOCAL_EXECUTION_HOST_ID &&
            routing.repo !== null &&
            isRepoOnCatalogHost(routing.repo)
        }
      }),
      repoId
    )
  }
}
