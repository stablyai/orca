import { homedir } from 'node:os'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import { ephemeralSetupTerminalSelectorId } from '#shared/workspace-setup/ephemeral-setup-terminal-worktree-id'
import { FLOATING_TERMINAL_WORKTREE_ID } from '#shared/workspace/identity/floating-workspace-id'
import { isFloatingWorkspaceSelector } from '#shared/workspace/identity/floating-workspace-worktree'
import { parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import type { Worktree } from '#shared/worktree/types'
import { resolveFloatingTerminalCwd } from '../../../workspaces/paths/floating-workspace-directory'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { TerminalWorkspaceLaunchScope } from '../../orchestration/terminal-authority/structured-sessions/runtime-legacy-worker-terminal-recovery-types'
import { blockedWslDistroForPath } from '../../../wsl/filesystem/wsl-unc-access-gate'
import { probeRecoveredStartupCwdDirectory } from '../../../pty/host-env/startup-cwd-directory-exists'
import { isWorkspaceSelectorNotFound } from '../../workspaces/catalog/workspace-selector-candidates'
import { launchTargetGitSelector } from '../../workspaces/catalog/launch-target-git-selector'
import type { ResolvedWorktree } from '../../workspaces/catalog/runtime-worktree-path-identity'
import type { ScopedWorktreeReads } from '../../workspaces/catalog/scoped-worktree-row-resolution'
import type { WorkspaceLookups } from '../../workspaces/catalog/workspace-lookups-contract'
import { resolveWorktreeLaunchHost } from '../../workspaces/catalog/worktree-launch-host-repo'
import type { RuntimeWorkspaceSelection } from '../../workspaces/runtime-workspace-selection'
import { resolveCreatedWorktreeTerminalTarget } from './runtime-created-worktree-terminal-target'
import { triggerWorktreeLaunchPushTargetMaterialization } from './runtime-terminal-spawn-push-target-materialization'
import {
  CheckoutIdentityChangedError,
  verifyCheckoutIdentity,
  type ExpectedCheckoutIdentity
} from '../../orchestration/workers/checkout-identity'
import type { ResolvedTerminalWorkspaceLaunchTarget } from './terminal-workspace-launch-target'

type LaunchOptions = {
  wslUserAct?: boolean
  readOnly?: boolean
  /** Restarts a saved pane, so its workspace may be one Git's listing misses. */
  reopensPane?: boolean
  expectedCheckout?: ExpectedCheckoutIdentity
  materializePushTarget?: boolean
}

export type TerminalWorkspaceTargetSources = {
  getStore(): RuntimeStore | null
  selection: RuntimeWorkspaceSelection
  folderToWorktree(folder: FolderWorkspace): ResolvedWorktree
  resolveGitWorktree: WorkspaceLookups['resolveGitWorktreeSelector']
  savedLocalWorktree(worktreeId: string): ResolvedWorktree | null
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
      await this.targetOf(selector, createdWorktree, options, resolvedWorktree, resolvedFolder)
    ).scope
  }

  /** `reads`: one batch's owner-repo reads, so its lookups read each repo once. */
  async managedTargetOf(
    selector: string,
    requiredHostId?: ExecutionHostId,
    checkPath = true,
    reads?: ScopedWorktreeReads,
    readOnly?: boolean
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
    return this.targetOf(
      selector,
      undefined,
      readOnly ? { readOnly: true } : {},
      worktree,
      folder ?? undefined,
      checkPath
    )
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
      (await this.gitWorktree(launchTargetGitSelector(selector) ?? selector, options))
    return this.worktreeTarget(worktree, options)
  }

  /** A WSL move sleeps a workspace the lookup misses; its panes must open again if it stays here. */
  private async gitWorktree(selector: string, options: LaunchOptions): Promise<ResolvedWorktree> {
    try {
      return await this.sources.resolveGitWorktree(selector)
    } catch (error) {
      const saved =
        options.reopensPane && !options.readOnly && isWorkspaceSelectorNotFound(error)
          ? this.sources.savedLocalWorktree(selector.replace(/^id:/, ''))
          : null
      // A blocked distro is not read: the start's own hold decides there.
      const there =
        saved &&
        ((await blockedWslDistroForPath(saved.path)) ||
          (await probeRecoveredStartupCwdDirectory(saved.path)))
      if (!there) {
        throw error
      }
      return saved
    }
  }

  private worktreeTarget(
    worktree: ResolvedWorktree,
    options: LaunchOptions
  ): ResolvedTerminalWorkspaceLaunchTarget {
    const store = this.sources.getStore()
    // Repo ids are host-blind; resolve the worktree owner or refuse as unresolved rather than spawn locally with a remote cwd (#11163).
    const host = resolveWorktreeLaunchHost(store?.getRepos() ?? [], worktree)
    if (host.kind === 'ambiguous') {
      throw new Error('worktree_execution_host_unresolved')
    }
    // Metadata only (display name, hook settings); the routing decision is `host.connectionId`.
    const repo = host.repo ?? store?.getRepo(worktree.repoId) ?? null
    const scope = {
      id: worktree.id,
      path: worktree.taskFolderRoot ?? worktree.path,
      connectionId: host.connectionId,
      repo,
      folderWorkspace: null,
      ...(worktree.instanceId !== undefined ? { instanceId: worktree.instanceId } : {}),
      ...(worktree.createdAt !== undefined ? { createdAt: worktree.createdAt } : {})
    }
    if (
      options.expectedCheckout &&
      verifyCheckoutIdentity({
        recordedInstanceId: options.expectedCheckout.recordedInstanceId,
        recordedCreatedAt: options.expectedCheckout.recordedCreatedAt,
        workspace: scope
      }) !== 'exact'
    ) {
      throw new CheckoutIdentityChangedError()
    }
    if (options.materializePushTarget !== false) {
      triggerWorktreeLaunchPushTargetMaterialization(worktree, repo, store, options)
    }
    return {
      scope,
      managedWorktree: worktree
    }
  }
}
