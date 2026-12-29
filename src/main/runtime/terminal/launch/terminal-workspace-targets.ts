import { homedir } from 'node:os'
import {
  getSshTargetIdForExecutionHost,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import { ephemeralSetupTerminalSelectorId } from '#shared/workspace-setup/ephemeral-setup-terminal-worktree-id'
import { FLOATING_TERMINAL_WORKTREE_ID } from '#shared/workspace/identity/floating-workspace-id'
import { isFloatingWorkspaceSelector } from '#shared/workspace/identity/floating-workspace-worktree'
import { parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import type { Worktree } from '#shared/worktree/types'
import { resolveFloatingTerminalCwd } from '../../../workspaces/paths/floating-workspace-directory'
import { resolveWorktreeStartDirectoryForId } from '../../../workspace-hooks/worktree-start-directory'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { TerminalWorkspaceLaunchScope } from '../../orchestration/terminal-authority/structured-sessions/runtime-legacy-worker-terminal-recovery-types'
import { launchTargetGitSelector } from '../../workspaces/catalog/launch-target-git-selector'
import type { ResolvedWorktree } from '../../workspaces/catalog/runtime-worktree-path-identity'
import type { ScopedWorktreeReads } from '../../workspaces/catalog/scoped-worktree-row-resolution'
import type { WorkspaceLookups } from '../../workspaces/catalog/workspace-lookups-contract'
import { resolveWorktreeHostRouting } from '../../workspaces/catalog/worktree-launch-host-repo'
import type { RuntimeWorkspaceSelection } from '../../workspaces/runtime-workspace-selection'
import { resolveCreatedWorktreeTerminalTarget } from './runtime-created-worktree-terminal-target'
import { triggerWorktreeLaunchPushTargetMaterialization } from './runtime-terminal-spawn-push-target-materialization'
import type { ResolvedTerminalWorkspaceLaunchTarget } from './terminal-workspace-launch-target'

type LaunchOptions = {
  wslUserAct?: boolean
  readOnly?: boolean
  /** Launch scopes resolve `worktree.startDir`; metadata lookups skip the file read. */
  resolveStartDir?: boolean
}

export type TerminalWorkspaceTargetSources = {
  getStore(): RuntimeStore | null
  selection: RuntimeWorkspaceSelection
  folderToWorktree(folder: FolderWorkspace): ResolvedWorktree
  resolveGitWorktree: WorkspaceLookups['resolveGitWorktreeSelector']
  showWorktree(selector: string, requiredHostId: ExecutionHostId): Promise<ResolvedWorktree>
}

/** Where a terminal opens for a selector: a git worktree, a folder, a setup panel or the floating workspace. */
export class TerminalWorkspaceTargets {
  constructor(private readonly sources: TerminalWorkspaceTargetSources) {}

  // Floating terminals and chats must use the panel's configured floating directory.
  async floatingPath(userAct = false): Promise<string> {
    const store = this.sources.getStore()
    return store
      ? resolveFloatingTerminalCwd(
          store,
          { path: store.getSettings().floatingTerminalCwd },
          { userAct }
        )
      : homedir()
  }

  async scopeOf(
    selector: string,
    createdWorktree?: Worktree,
    options: LaunchOptions = {},
    resolvedWorktree?: ResolvedWorktree,
    resolvedFolder?: FolderWorkspace
  ): Promise<TerminalWorkspaceLaunchScope> {
    return (
      await this.targetOf(
        selector,
        createdWorktree,
        { ...options, resolveStartDir: true },
        resolvedWorktree,
        resolvedFolder
      )
    ).scope
  }

  /** `reads`: one batch's owner-repo reads, so its lookups read each repo once. */
  async managedTargetOf(
    selector: string,
    requiredHostId?: ExecutionHostId,
    checkPath = true,
    reads?: ScopedWorktreeReads
  ): Promise<ResolvedTerminalWorkspaceLaunchTarget> {
    const key = selector.startsWith('id:') ? selector.slice(3) : selector
    const isFolder = parseWorkspaceKey(key)?.type === 'folder'
    const folder = isFolder
      ? this.sources.selection.resolveFolder(selector, requiredHostId)
      : undefined
    const gitSelector = reads ? launchTargetGitSelector(selector) : null
    const worktree =
      requiredHostId && !isFolder
        ? await this.sources.showWorktree(selector, requiredHostId)
        : reads && gitSelector !== null
          ? // The Git row the launch target would resolve, through the batch's reads; a miss throws as there.
            await this.sources.resolveGitWorktree(gitSelector, undefined, reads)
          : undefined
    return this.targetOf(selector, undefined, {}, worktree, folder ?? undefined, checkPath)
  }

  private async targetOf(
    selector: string,
    createdWorktree?: Worktree,
    options: LaunchOptions = {},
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
          path: setupTerminalId ? homedir() : await this.floatingPath(options.wslUserAct),
          connectionId: null,
          repo: null,
          folderWorkspace: null
        },
        managedWorktree: null
      }
    }

    const folderScope = await this.sources.selection.folderLaunchScope(
      selector,
      options,
      resolvedFolder,
      // A read must not touch the disk: a WSL UNC path would start its distro.
      checkPath && !options.readOnly
    )
    if (folderScope) {
      return {
        scope: folderScope,
        managedWorktree: this.sources.folderToWorktree(folderScope.folderWorkspace)
      }
    }

    const worktree =
      resolvedWorktree ??
      resolveCreatedWorktreeTerminalTarget(this.sources.getStore(), selector, createdWorktree) ??
      (await this.sources.resolveGitWorktree(launchTargetGitSelector(selector) ?? selector))
    return this.worktreeTarget(worktree, options)
  }

  private async worktreeTarget(
    worktree: ResolvedWorktree,
    options: LaunchOptions
  ): Promise<ResolvedTerminalWorkspaceLaunchTarget> {
    const store = this.sources.getStore()
    // Repo ids are host-blind; resolve the worktree owner or refuse as unresolved rather than spawn locally with a remote cwd (#11163).
    const routing = resolveWorktreeHostRouting(store?.getRepos() ?? [], worktree)
    if (routing.kind === 'ambiguous') {
      throw new Error('worktree_execution_host_unresolved')
    }
    const hostId = routing.kind === 'resolved' ? routing.hostId : LOCAL_EXECUTION_HOST_ID
    const connectionId =
      routing.kind === 'resolved' ? getSshTargetIdForExecutionHost(routing.hostId) : null
    // Metadata only (display name, hook settings); `hostId` is the routing decision.
    const repo =
      (routing.kind === 'resolved' ? routing.repo : null) ?? store?.getRepo(worktree.repoId) ?? null
    triggerWorktreeLaunchPushTargetMaterialization(worktree, repo, store, options)
    const taskFolderRoot = worktree.taskFolderRoot
    const defaultStartCwd =
      !options.resolveStartDir ||
      options.readOnly ||
      hostId !== LOCAL_EXECUTION_HOST_ID ||
      connectionId !== null ||
      (taskFolderRoot && taskFolderRoot !== worktree.path)
        ? undefined
        : await resolveWorktreeStartDirectoryForId(store, worktree.id, {
            connectionId,
            hostId,
            wake: options.wslUserAct === true
          })
    return {
      scope: {
        id: worktree.id,
        path: taskFolderRoot ?? worktree.path,
        ...(defaultStartCwd ? { defaultStartCwd } : {}),
        connectionId,
        repo,
        folderWorkspace: null
      },
      managedWorktree: worktree
    }
  }
}
