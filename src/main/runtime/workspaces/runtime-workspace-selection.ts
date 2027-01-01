import type { FolderWorkspace } from '#shared/folder-workspaces/folder-workspace-types'
import {
  getRepoExecutionHostId,
  getRepoSshConnectionId,
  parseExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import { botOfHomeWorkspace } from '#shared/bots/workspaces/bot-homes'
import { WORKSPACE_ON_OTHER_RUNTIME } from '#shared/remote-runtime/protocol/preflight-runtime-capabilities'
import { wslDistroHoldMessage } from '#shared/remote-runtime/wsl-hosts/wsl-distro-stopped-hold'
import { FLOATING_TERMINAL_WORKTREE_ID } from '#shared/workspace/identity/floating-workspace-id'
import { isFloatingWorkspaceSelector } from '#shared/workspace/identity/floating-workspace-worktree'
import { folderWorkspaceKey, parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import {
  assertFolderWorkspacePathUsable,
  getResolvedFolderWorkspacePathStatus,
  inferFolderWorkspacePathConnection
} from '../../project-groups/folder-workspace-path-status'
import {
  blockedWslDistroForPath,
  runAsWslUserAct,
  WslBridgeOfflineError,
  wslDistroForPath
} from '../../wsl/filesystem/wsl-unc-access-gate'
import type { RuntimeStore } from '../construction/runtime-store-contract'
import type { TerminalWorkspaceLaunchScope } from '../orchestration/terminal-authority/structured-sessions/runtime-legacy-worker-terminal-recovery-types'
import type { ResolvedWorktree } from './catalog/runtime-worktree-path-identity'
import {
  resolveKeyedFolderWorkspaceFromStore as resolveFolderKey,
  type FolderCatalog,
  type WorkspaceSelectorOptions,
  WORKSPACE_SELECTOR_NOT_FOUND
} from './catalog/workspace-selector-candidates'
import type { WorkspaceSelectorLookup } from './workspace-selector-lookup'

type RuntimeWorkspaceSelectionHost = {
  getStore(): RuntimeStore | null
  resolveCandidate(
    ...args: Parameters<WorkspaceSelectorLookup['resolveWorkspace']>
  ): ReturnType<WorkspaceSelectorLookup['resolveWorkspace']>
  folderToWorktree(folder: FolderWorkspace): ResolvedWorktree
  floatingToWorktree(path: string): ResolvedWorktree
}

/** Turns a selector into the workspace it names, folder workspaces included. */
export class RuntimeWorkspaceSelection {
  constructor(private readonly host: RuntimeWorkspaceSelectionHost) {}

  folderConnectionId(workspace: FolderWorkspace): string | null {
    const repos = this.host.getStore()?.getRepos() ?? []
    const projectGroups = this.host.getStore()?.getProjectGroups() ?? []
    const connection = inferFolderWorkspacePathConnection({
      folderPath: workspace.folderPath,
      projectGroupId: workspace.projectGroupId,
      connectionId: workspace.connectionId ?? null,
      projectGroups,
      repos
    })
    if (connection.kind === 'ambiguous') {
      // Why: a PTY spawns on one runtime target; mixed child-repo connections need an explicit V2 routing decision.
      throw new Error('folder_workspace_connection_ambiguous')
    }
    return connection.kind === 'ssh' ? connection.connectionId : null
  }

  /** `wslUserAct`: the user's start, so its folder check may start a stopped WSL distro. */
  async folderLaunchScope(
    selector: string,
    options: { wslUserAct?: boolean; folderCatalog?: FolderCatalog } = {},
    resolvedFolder?: FolderWorkspace,
    checkPath = true
  ): Promise<(TerminalWorkspaceLaunchScope & { folderWorkspace: FolderWorkspace }) | null> {
    const workspace =
      resolvedFolder ??
      resolveFolderKey(this.host.getStore(), selector, undefined, options.folderCatalog)
    if (!workspace) {
      return null
    }
    if (!this.host.getStore()) {
      throw new Error('runtime_unavailable')
    }
    const host = parseExecutionHostId(workspace.executionHostId)
    if (resolvedFolder && host?.kind === 'runtime' && checkPath) {
      throw new Error(WORKSPACE_ON_OTHER_RUNTIME)
    }
    const connectionId = getRepoSshConnectionId(workspace)
    if (checkPath) {
      // Every chat, worker and terminal that starts here asks for its folder first.
      const bots = this.host.getStore()?.getBots() ?? []
      if (botOfHomeWorkspace(bots, folderWorkspaceKey(workspace.id))?.deleting) {
        throw new Error('bot_not_found')
      }
      const readStatus = () =>
        getResolvedFolderWorkspacePathStatus(workspace, getRepoExecutionHostId(workspace))
      if (options.wslUserAct) {
        assertFolderWorkspacePathUsable(
          await runAsWslUserAct(wslDistroForPath(workspace.folderPath), readStatus)
        )
      } else {
        // Background work holds with Start, before any physical folder check.
        const blocked = await blockedWslDistroForPath(workspace.folderPath)
        if (blocked?.state === 'offline') {
          throw new WslBridgeOfflineError(blocked.distro, blocked.drive, blocked.driveProject)
        }
        if (blocked) {
          throw new Error(wslDistroHoldMessage(blocked.distro, blocked.state))
        }
        assertFolderWorkspacePathUsable(await readStatus())
      }
    }
    return {
      id: folderWorkspaceKey(workspace.id),
      path: workspace.folderPath,
      connectionId,
      repo: null,
      folderWorkspace: workspace,
      // Folder UUID ids are minted per creation and never reused.
      instanceId: workspace.id,
      createdAt: workspace.createdAt
    }
  }

  resolveFolder(selector: string, requiredHostId?: ExecutionHostId): FolderWorkspace | null {
    return resolveFolderKey(this.host.getStore(), selector, requiredHostId)
  }

  /** Folder workspaces first, then Git worktrees; project-group folders have no repo row (STA-12562). Launching needs the folder on disk; teardown must not. */
  async resolve(
    selector: string,
    options: WorkspaceSelectorOptions = {}
  ): Promise<ResolvedWorktree> {
    const candidate = await this.host.resolveCandidate(selector, options)
    if (candidate.kind === 'worktree') {
      return candidate.worktree
    }
    const folderWorkspace = options.requireUsableFolderPath
      ? (
          await this.folderLaunchScope(
            folderWorkspaceKey(candidate.folder.id),
            {},
            candidate.folder
          )
        )?.folderWorkspace
      : candidate.folder
    if (!folderWorkspace) {
      throw new Error(WORKSPACE_SELECTOR_NOT_FOUND)
    }
    return this.host.folderToWorktree(folderWorkspace)
  }

  async resolveEmulatorId(selector: string): Promise<string> {
    if (isFloatingWorkspaceSelector(selector)) {
      return FLOATING_TERMINAL_WORKTREE_ID
    }
    const key = selector.startsWith('id:') ? selector.slice(3) : selector
    const parsed = parseWorkspaceKey(key)
    // Emulator association needs a unique folder identity, not a physical launch host.
    if (parsed?.type === 'folder') {
      const rows =
        this.host
          .getStore()
          ?.getFolderWorkspaces()
          .filter((workspace) => workspace.id === parsed.folderWorkspaceId) ?? []
      if (rows.length !== 1) {
        throw new Error(rows.length ? 'selector_ambiguous' : WORKSPACE_SELECTOR_NOT_FOUND)
      }
      return folderWorkspaceKey(rows[0].id)
    }
    return (await this.resolve(selector)).id
  }

  resolveForBrowser(selector: string): Promise<ResolvedWorktree> {
    if (isFloatingWorkspaceSelector(selector)) {
      // Browser commands consume only the workspace id and local host identity; never probe the terminal cwd on disk.
      return Promise.resolve(this.host.floatingToWorktree(''))
    }
    return this.resolve(selector, { requireUsableFolderPath: true })
  }
}
