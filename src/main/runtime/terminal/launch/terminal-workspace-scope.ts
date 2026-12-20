import { OrcaRuntimeWithBrowserWorkspaceRouting } from '../../browser/client-pages/runtime-browser-workspace-routing'

import {
  floatingWorkspaceToWorktree,
  isFloatingWorkspaceSelector
} from '../../../../shared/workspace/identity/floating-workspace-worktree'
import { resolveFloatingTerminalCwd } from '../../../ipc/worktrees/floating-workspace-directory'
import type { BrowserNetworkExecutionHost } from '../../../../shared/browser/client-hosting/browser-network-execution-host'
import {
  type ExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  getConnectionExecutionHostId,
  getWorktreeExecutionHostId,
  parseExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { resolveRuntimeBrowserNetworkExecutionHost } from '../../browser/network/runtime-browser-network-execution-host'
import { resolveLocalProjectRuntimeForWorktreeId } from '../../../workspaces/execution-host/local-project-runtime-resolution'
import { getRegisteredSshState } from '../../../ssh/targets/ssh-target-registry'
import {
  resolveWorktreeHostRouting,
  resolveWorktreeLaunchHost
} from '../../workspaces/catalog/worktree-launch-host-repo'
import {
  folderWorkspaceKey,
  parseWorkspaceKey
} from '../../../../shared/workspace/identity/workspace-scope'
import type { FolderWorkspace } from '../../../../shared/folder-workspaces/folder-workspace-types'
import { launchTargetGitSelector } from '../../workspaces/catalog/launch-target-git-selector'
import type { ResolvedWorktree } from '../../workspaces/catalog/runtime-worktree-path-identity'
import type { Worktree } from '../../../../shared/worktree/types'
import { folderWorkspaceToWorktree } from '../../../../shared/folder-workspaces/folder-workspace-worktree'
import type { TerminalWorkspaceLaunchScope } from '../../orchestration/terminal-authority/structured-sessions/runtime-legacy-worker-terminal-recovery-types'
import { resolveTerminalStartupCwd } from '../../../../shared/shell/launch/terminal-startup-cwd'

import type { ResolvedTerminalWorkspaceLaunchTarget } from './terminal-workspace-launch-target'
import { FLOATING_TERMINAL_WORKTREE_ID } from '../../../../shared/workspace/identity/floating-workspace-id'
import { homedir } from 'node:os'
import { getExplicitWorktreeIdSelector } from '../../workspaces/catalog/runtime-worktree-selection'
import { getRepoIdFromWorktreeId, worktreeIdsEqual } from '../../../../shared/worktree/id'
import { WORKTREE_ID_SEPARATOR } from '../../../../shared/terminal/pty/lifecycle/pty-session-id-format'
import { getPtyExecutionHost } from '../../../../shared/terminal/pty/lifecycle/terminal-execution-host'
import { WorktreeIdRequiresFullPathError } from '../../workspaces/lineage/worktree-id-requires-full-path-error'
import { triggerTerminalSpawnPushTargetMaterialization } from './runtime-terminal-spawn-push-target-materialization'
import { resolveCreatedWorktreeTerminalTarget } from './runtime-created-worktree-terminal-target'
import { ephemeralSetupTerminalSelectorId } from '../../../../shared/workspace-setup/ephemeral-setup-terminal-worktree-id'
const AGENT_HOOK_RUNTIME_ENV_KEYS = [
  'ORCA_AGENT_HOOK_PORT',
  'ORCA_AGENT_HOOK_TOKEN',
  'ORCA_AGENT_HOOK_ENV',
  'ORCA_AGENT_HOOK_VERSION',
  'ORCA_AGENT_HOOK_TRANSPORT',
  'ORCA_AGENT_HOOK_ENDPOINT'
] as const

export type TerminalWorkspaceCreationEvidence = [
  createdWorktree?: Worktree,
  resolvedWorktree?: ResolvedWorktree,
  resolvedFolder?: FolderWorkspace
]

// Why: folder and floating workspaces have no worktree row, so no parent, children or lineage.
function withoutWorktreeLineage(worktree: Worktree): ResolvedWorktree {
  return {
    ...worktree,
    parentWorktreeId: null,
    childWorktreeIds: [],
    lineage: null,
    git: {
      path: worktree.path,
      head: worktree.head,
      branch: worktree.branch,
      isBare: worktree.isBare,
      isMainWorktree: worktree.isMainWorktree
    }
  }
}

export abstract class OrcaRuntimeWithResolveBrowserNetworkExecutionHostForWorktree extends OrcaRuntimeWithBrowserWorkspaceRouting {
  protected resolveBrowserNetworkExecutionHostForWorktree(worktree?: {
    id: string
    repoId?: string
    hostId?: ExecutionHostId
  }): BrowserNetworkExecutionHost | Promise<BrowserNetworkExecutionHost> {
    const repo = worktree?.repoId ? this.requireStore().getRepo(worktree.repoId) : undefined
    const executionHostId = worktree
      ? getWorktreeExecutionHostId(worktree, repo)
      : LOCAL_EXECUTION_HOST_ID
    const parsedHost = parseExecutionHostId(executionHostId)
    return resolveRuntimeBrowserNetworkExecutionHost({
      runtimeId: this.getRuntimeId(),
      runtimeRevision: this.getStartedAt(),
      executionHostId,
      ...(worktree
        ? {
            projectRuntime: resolveLocalProjectRuntimeForWorktreeId(
              this.requireStore(),
              worktree.id
            )
          }
        : {}),
      ...(parsedHost?.kind === 'ssh'
        ? { sshState: getRegisteredSshState(parsedHost.targetId) }
        : {})
    })
  }

  protected async resolveEmulatorCleanupWorkspaceId(selector: string): Promise<string> {
    const parsed = parseWorkspaceKey(selector.startsWith('id:') ? selector.slice(3) : selector)
    return parsed?.type === 'folder'
      ? folderWorkspaceKey(parsed.folderWorkspaceId)
      : this.resolveEmulatorWorkspaceId(selector)
  }

  // Floating terminals and chats must use the panel's configured floating directory.
  protected async resolveFloatingWorkspacePath(): Promise<string> {
    const store = this.store
    return store
      ? resolveFloatingTerminalCwd(store, { path: store.getSettings().floatingTerminalCwd })
      : homedir()
  }

  protected floatingWorkspaceToResolvedWorktree(path: string): ResolvedWorktree {
    return withoutWorktreeLineage(floatingWorkspaceToWorktree(path))
  }

  protected folderWorkspaceToResolvedWorktree(folderWorkspace: FolderWorkspace): ResolvedWorktree {
    return withoutWorktreeLineage(folderWorkspaceToWorktree(folderWorkspace))
  }

  resolveWorkspaceTerminalStartupCwd(
    workspace: Pick<TerminalWorkspaceLaunchScope, 'path'>,
    requestedCwd?: string | null
  ): string | undefined {
    return resolveTerminalStartupCwd(workspace.path, requestedCwd)
  }

  async resolveTerminalWorkspaceLaunchScope(
    selector: string,
    createdWorktree?: Worktree,
    options: { wslUserAct?: boolean; readOnly?: boolean } = {},
    resolvedWorktree?: ResolvedWorktree,
    resolvedFolder?: FolderWorkspace
  ): Promise<TerminalWorkspaceLaunchScope> {
    return (
      await this.resolveTerminalWorkspaceLaunchTarget(
        selector,
        createdWorktree,
        options,
        resolvedWorktree,
        resolvedFolder
      )
    ).scope
  }

  protected async resolveTerminalWorkspaceLaunchTarget(
    selector: string,
    createdWorktree?: Worktree,
    options: { wslUserAct?: boolean; readOnly?: boolean } = {},
    resolvedWorktree?: ResolvedWorktree,
    resolvedFolder?: FolderWorkspace,
    checkPath = true
  ): Promise<ResolvedTerminalWorkspaceLaunchTarget> {
    const setupTerminalId = ephemeralSetupTerminalSelectorId(selector)
    if (setupTerminalId || isFloatingWorkspaceSelector(selector)) {
      // No repo/worktree row behind either; setup panels open in home, like their own window spawn.
      return {
        scope: {
          id: setupTerminalId ?? FLOATING_TERMINAL_WORKTREE_ID,
          path: setupTerminalId ? homedir() : await this.resolveFloatingWorkspacePath(),
          connectionId: null,
          repo: null,
          folderWorkspace: null
        },
        managedWorktree: null
      }
    }

    const folderScope = await this.resolveFolderWorkspaceLaunchScope(
      selector,
      options,
      resolvedFolder,
      // A read must not touch the disk: a WSL UNC path would start its distro.
      checkPath && !options.readOnly
    )
    if (folderScope) {
      return {
        scope: folderScope,
        managedWorktree: this.folderWorkspaceToResolvedWorktree(folderScope.folderWorkspace)
      }
    }

    const worktreeSelector = launchTargetGitSelector(selector) ?? selector
    const worktree =
      resolvedWorktree ??
      resolveCreatedWorktreeTerminalTarget(this.store, selector, createdWorktree) ??
      (await this.resolveGitWorktreeSelector(worktreeSelector))
    // Repo ids are host-blind; resolve the worktree owner or refuse as unresolved rather than spawn locally with a remote cwd (#11163).
    const resolution = resolveWorktreeLaunchHost(this.store?.getRepos() ?? [], worktree)
    if (resolution.kind === 'ambiguous') {
      throw new Error('worktree_execution_host_unresolved')
    }
    // Metadata only (display name, hook settings); the routing decision is `resolution.connectionId`.
    const repo = resolution.repo ?? this.store?.getRepo(worktree.repoId) ?? null
    triggerTerminalSpawnPushTargetMaterialization(
      worktree.path,
      // A read must not add remotes or fetch; only a spawn prepares the push target.
      options.readOnly ? undefined : worktree.pushTarget,
      repo,
      this.store,
      worktree.repoId,
      worktree.id
    )
    return {
      scope: {
        id: worktree.id,
        path: worktree.taskFolderRoot ?? worktree.path,
        connectionId: resolution.connectionId,
        repo,
        folderWorkspace: null
      },
      managedWorktree: worktree
    }
  }

  protected buildTerminalWorkspaceEnv(
    scope: TerminalWorkspaceLaunchScope,
    baseEnv: Record<string, string>,
    agentTeamsEnv?: Record<string, string>
  ): Record<string, string> {
    const cleanBaseEnv = { ...baseEnv }
    for (const key of AGENT_HOOK_RUNTIME_ENV_KEYS) {
      delete cleanBaseEnv[key]
    }
    // Spawn stamps pane ids and jcode dir; match the window's ORCA_WORKSPACE_ID for every workspace kind.
    const env = {
      ...cleanBaseEnv,
      ...agentTeamsEnv,
      ...this.buildAgentHookPtyEnv?.(),
      ORCA_WORKSPACE_ID: scope.id
    }
    if (!scope.folderWorkspace) {
      return env
    }
    return {
      ...env,
      ORCA_PROJECT_GROUP_ID: scope.folderWorkspace.projectGroupId,
      ORCA_WORKSPACE_ROOT: scope.folderWorkspace.folderPath
    }
  }

  protected getValidatedExplicitWorktreeIdSelector(selector: string | undefined): string | null {
    const worktreeId = getExplicitWorktreeIdSelector(selector)
    if (
      worktreeId &&
      !worktreeId.includes(WORKTREE_ID_SEPARATOR) &&
      this.store?.getRepo(worktreeId)
    ) {
      // Why: a registered repo id is a known-invalid worktree id; reject early before fast paths or Git/SSH scans hide the mistake.
      throw new WorktreeIdRequiresFullPathError()
    }
    return worktreeId
  }

  /** Keeps host-owned session keys intact; accepts one path alias and rejects ambiguous matches. */
  getExplicitSessionWorktreeIdSelector(selector: string | undefined): string | null {
    const worktreeId = this.getValidatedExplicitWorktreeIdSelector(selector)
    if (
      !worktreeId?.includes(WORKTREE_ID_SEPARATOR) ||
      this.mobileSessionTabsByWorktree.has(worktreeId)
    ) {
      return worktreeId
    }
    // Why: clients normalize Windows paths, but tab maps retain the host's original spelling.
    const knownIds = new Set([
      ...this.mobileSessionTabsByWorktree.keys(),
      ...Object.keys(this.getOwnWorkspaceSessionForWorktree(worktreeId)?.tabsByWorktree ?? {})
    ])
    // Why: live PTYs keep their registered spelling, so an exact PTY key must never be rewritten.
    for (const pty of this.ptysById.values()) {
      if (pty.connected) {
        knownIds.add(pty.worktreeId)
      }
    }
    if (knownIds.has(worktreeId)) {
      return worktreeId
    }
    const matches = [...knownIds].filter((knownId) => worktreeIdsEqual(knownId, worktreeId))
    if (matches.length > 1) {
      throw new Error('selector_ambiguous')
    }
    const matchedId = matches[0]
    if (!matchedId) {
      return worktreeId
    }
    const owner = resolveWorktreeHostRouting(this.store?.getRepos?.() ?? [], {
      repoId: getRepoIdFromWorktreeId(worktreeId)
    })
    if (owner.kind === 'ambiguous') {
      throw new Error('worktree_execution_host_unresolved')
    }
    if (owner.kind === 'resolved') {
      const ownerIsRuntime = parseExecutionHostId(owner.hostId)?.kind === 'runtime'
      const ptyIds = new Set<string>()
      for (const tab of this.mobileSessionTabsByWorktree.get(matchedId)?.tabs ?? []) {
        if (tab.type === 'terminal') {
          const ptyId = tab.ptyId ?? tab.parentLayout?.ptyIdsByLeafId?.[tab.leafId]
          if (ptyId) {
            ptyIds.add(ptyId)
          }
        }
      }
      for (const [ptyId, pty] of this.ptysById) {
        if (pty.connected && worktreeIdsEqual(pty.worktreeId, matchedId)) {
          ptyIds.add(ptyId)
        }
      }
      for (const ptyId of ptyIds) {
        const pty = this.ptysById.get(ptyId)
        const hostId =
          getPtyExecutionHost(ptyId) ??
          (pty && !ownerIsRuntime ? getConnectionExecutionHostId(pty.connectionId) : null)
        // Conflicting aliases could rescue foreign PTYs; unattributed remote ids are valid only under runtime owners.
        if (hostId && hostId !== owner.hostId && (hostId !== 'foreign' || !ownerIsRuntime)) {
          throw new Error('worktree_execution_host_unresolved')
        }
      }
    }
    return matchedId
  }
}
