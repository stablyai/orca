import type { RuntimeRemoteFetchController } from '../../repositories/runtime-remote-fetch-controller'
import {
  guardWslUncPathAccess,
  wslDistroForPath,
  wslStopTripwireForPath
} from '../../../wsl/filesystem/wsl-unc-access-gate'
import { readLinkedCheckoutProject } from '../../workspaces/catalog/local-checkout-owner'
import { resolveWorktreeHostPath } from '#shared/git/metadata/git-metadata-path'
import type { FolderDiffCatalog } from '../../../source-control/original-folder-diff'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import type { SourceControlAiSettingsInput } from '#shared/source-control/ai/source-control-ai-operation-resolution'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import type { Repo } from '#shared/repository/repo-types'
import type { GitPushTarget, GitWorktreeInfo, Worktree } from '#shared/worktree/types'
import type { GitRuntimeOptions } from '../../../git/command-runner/git-runtime-options'
import {
  getInteractiveSharedLinkPaths,
  getWorktreeSharedLinkPathsAsync
} from '../../../git/worktrees/content-paths/worktree-shared-directories'
import {
  ExecutionHostNotDispatchableError,
  resolveGitRouteForHost
} from '../../../providers/execution-host-provider-dispatch'
import type {
  createLocalGitProvider,
  LocalGitProvider,
  LocalGitProviderOptions
} from '../../../providers/git/local-provider'
import { SshHostNotServedError } from '../../../providers/ssh-host-not-served-error'
import type { CommitMessageAgentEnvironmentResolvers } from '../../../text-generation/execution/commit-message-agent-environment'
import type { AgentModelCatalogService } from '../../../native-chat/agent-model-catalog/agent-model-catalog-service-contract'
import type { PullRequestLinkedIssueMeta } from '../../../source-control/pull-request-linked-issue'
import { normalizeRuntimeRelativePath } from '../../../filesystem/runtime-relative-paths'

export type ResolvedRuntimeGitWorktree = Worktree & { git: GitWorktreeInfo }

export type RuntimeGitTarget = {
  worktree: ResolvedRuntimeGitWorktree
  /** Repo display/settings metadata may come from another host; only executionHostId decides routing. */
  repo?: Repo
  /** Required execution host: resolution must refuse unknown routes, never conflate unresolved/runtime/local as absent connectionId (#11163). */
  executionHostId: ExecutionHostId
  /** Only consulted when `executionHostId` is `local`; see `localGitOptionsForTarget`. */
  localGitOptions?: GitRuntimeOptions
}

export type RuntimeGitCommandHost = {
  resolveRuntimeGitTarget(selector: string): Promise<RuntimeGitTarget>
  /** The real path, refused when a link leads it out of Orca's projects, as for a file read. */
  authorizePath(path: string): Promise<string>
  getFolderDiffCatalog?(): FolderDiffCatalog
  /** Orca's other projects in this worktree, which a discard must keep. */
  getOtherProjectsInside?(worktree: Pick<Worktree, 'repoId' | 'path'>): Promise<string[]>
  /** Shares the create's fetch queue and freshness. */
  getRemoteFetches?(): RuntimeRemoteFetchController
  getRuntimeSettings(): SourceControlAiSettingsInput &
    Partial<Pick<GlobalSettings, 'agentDefaultArgs' | 'agentDefaultEnv' | 'httpProxyUrl'>>
  getCommitMessageAgentEnvironment?(): CommitMessageAgentEnvironmentResolvers | undefined
  getStructuredAgentModelCatalog?(): Promise<AgentModelCatalogService | undefined>
  /** `undefined` keeps cached metadata; `null` is the authoritative unlinked answer. */
  getWorktreeLinkedIssue?(worktreeId: string): number | null | undefined
  getWorktreeLinkedIssueMeta?(worktreeId: string): PullRequestLinkedIssueMeta | null | undefined
  /** A user-facing reason when an agent is working in the checkout at this path, else null. */
  getAgentSwitchBlocker?(worktreePath: string): Promise<string | null>
  /** Clear the old branch's review links and push target, then publish the new branch to every client. */
  recordBranchSwitched?(
    worktree: Pick<Worktree, 'id' | 'hostId' | 'repoId'>,
    detached?: boolean
  ): void
  /** Persist lazily created push remotes for orphan cleanup (#17842); sync materialization skips Store to avoid ownership/refspec side effects (#17828). */
  persistMaterializedPushTarget?(
    worktree: Pick<Worktree, 'id' | 'hostId'>,
    pushTarget: GitPushTarget
  ): void
}

/** Dispatch only hosts this process serves. runtime:<env> targets belong to that server's nested SSH namespace; local lookup could dial a same-named wrong host. */
export type RuntimeGitRoute =
  | { kind: 'local'; createProvider: typeof createLocalGitProvider }
  /** An SSH target this process does not serve; it fails or reports unavailable, never runs here. */
  | { kind: 'ssh'; connectionId: string }

export function runtimeGitRouteForTarget(target: RuntimeGitTarget): RuntimeGitRoute {
  const route = resolveGitRouteForHost(target.executionHostId)
  switch (route.kind) {
    case 'local':
      return { kind: 'local', createProvider: route.createProvider }
    case 'ssh':
      return { kind: 'ssh', connectionId: route.connectionId }
    case 'runtime':
      throw new ExecutionHostNotDispatchableError(route.hostId)
  }
}

/** The local route for work this process runs itself; `ssh:` and `runtime:` hosts throw. */
export function requireLocalRuntimeGitRoute(
  target: RuntimeGitTarget
): Extract<RuntimeGitRoute, { kind: 'local' }> {
  const route = runtimeGitRouteForTarget(target)
  if (route.kind === 'ssh') {
    throw new SshHostNotServedError(route.connectionId)
  }
  return route
}

/** A provider for the target's own host; an `ssh:` host and a `runtime:` host both throw. */
export function requireRuntimeGitProvider(
  target: RuntimeGitTarget,
  options?: Pick<LocalGitProviderOptions, 'diffContent' | 'forgeRemotes'>
): LocalGitProvider {
  const { repo } = target
  const local = localGitOptionsForTarget(target)
  return requireLocalRuntimeGitRoute(target).createProvider({
    ...local,
    ...options,
    getSharedLinkPaths: async (purpose) => {
      if (!repo) {
        return []
      }
      if (getRepoExecutionHostId(repo) === target.executionHostId) {
        return purpose === 'stage'
          ? getInteractiveSharedLinkPaths(repo)
          : getWorktreeSharedLinkPathsAsync(repo)
      }
      // Resolve the selected host's project without letting a linked checkout set its own exclusions.
      const checkout = resolveWorktreeHostPath(target.worktree.path, local)
      const { symlinkPaths } = repo
      if (!checkout) {
        return symlinkPaths ?? []
      }
      const read = async () => {
        const check = wslStopTripwireForPath(checkout)
        const project = target.worktree.git?.isMainWorktree
          ? checkout
          : await readLinkedCheckoutProject(checkout, local, purpose)
        check()
        return project
          ? getWorktreeSharedLinkPathsAsync({ path: project, symlinkPaths }, purpose)
          : (symlinkPaths ?? [])
      }
      return purpose === 'stage' && wslDistroForPath(checkout)
        ? guardWslUncPathAccess(checkout, read, { wake: true })
        : read()
    }
  })
}

export function localGitOptionsForTarget(target: RuntimeGitTarget): GitRuntimeOptions {
  // WSL routing describes *this* machine; no remote host may inherit it.
  return target.executionHostId === LOCAL_EXECUTION_HOST_ID ? (target.localGitOptions ?? {}) : {}
}

export function normalizeRuntimeGitRelativePath(
  filePath: string,
  target: RuntimeGitTarget
): string {
  // Must match gitReportedPath: a `\` converted only after validation could escape the worktree.
  const backslashIsSeparator =
    process.platform === 'win32' || Boolean(localGitOptionsForTarget(target).wslDistro)
  const relativePath = normalizeRuntimeRelativePath(
    filePath,
    backslashIsSeparator ? undefined : target.worktree.path
  )
  if (relativePath === '') {
    // Why: an empty Git pathspec can mutate the whole worktree.
    throw new Error('invalid_relative_path')
  }
  return relativePath
}
