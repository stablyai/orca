import type { ProjectExecutionRuntimeResolution } from '#shared/execution-host/project-execution-runtime'
import type { Repo } from '#shared/repository/repo-types'
import type { AgentDetectionHost } from '../../../preflight/workspace-agent-detection'
import { resolveLocalProjectRuntimeForWorktreeId } from '../../../workspaces/execution-host/local-project-runtime-resolution'
import type { RuntimeHost } from '../../construction/runtime-host-contract'
import type { TerminalWorkspaceLaunchScope } from '../../orchestration/terminal-authority/structured-sessions/runtime-legacy-worker-terminal-recovery-types'
import { agentLaunchPlatformForScope } from '../../terminal/launch/agent-launch-scope-runtime'
import { resolveRuntimeAgentDetectionHost } from '../catalog/runtime-agent-detection-host'
import type { RuntimeRepoSelector } from '../catalog/runtime-repo-selector'
import type { ResolvedWorktree } from '../catalog/runtime-worktree-path-identity'
import { RuntimeProjectLaunchContext } from './runtime-project-launch-context'

export type WorkspaceAgentEnvironmentSources = {
  resolveRepo(selector: RuntimeRepoSelector): Promise<Repo>
  resolveGitWorktree(selector: string): Promise<ResolvedWorktree>
}

/** The machine an agent of a workspace runs on: its platform, its project runtime and what is installed there. */
export class WorkspaceAgentEnvironment {
  readonly projectLaunch: RuntimeProjectLaunchContext

  constructor(
    private readonly host: RuntimeHost,
    private readonly sources: WorkspaceAgentEnvironmentSources
  ) {
    this.projectLaunch = new RuntimeProjectLaunchContext({
      resolveRepoSelector: (selector) => sources.resolveRepo(selector),
      requireStore: () => host.requireStore()
    })
  }

  platformOf(
    scope: Pick<TerminalWorkspaceLaunchScope, 'repo' | 'path'> & { connectionId?: string | null }
  ): NodeJS.Platform {
    // Orchestration passes a repo-only scope; the platform never reads its id or folder.
    return agentLaunchPlatformForScope(this.host.requireStore(), {
      id: '',
      folderWorkspace: null,
      ...scope,
      connectionId: scope.connectionId ?? null
    })
  }

  // Why: remote clients cannot resolve this runtime's WSL project preference,
  // so host-affecting RPCs (skill discovery) resolve it from the owning store.
  projectRuntimeOf(
    worktreeId: string | null | undefined
  ): ProjectExecutionRuntimeResolution | undefined {
    const { store } = this.host
    return store && worktreeId
      ? resolveLocalProjectRuntimeForWorktreeId(store, worktreeId)
      : undefined
  }

  async detectionHostOf(
    worktreeId: string | null | undefined,
    repoId?: string
  ): Promise<AgentDetectionHost> {
    return resolveRuntimeAgentDetectionHost(
      {
        store: this.host.store,
        resolveRepo: (selector) => this.sources.resolveRepo(selector),
        resolveWorktree: (selector) => this.sources.resolveGitWorktree(selector)
      },
      worktreeId,
      repoId
    )
  }
}
