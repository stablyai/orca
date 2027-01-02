import { isRepoOnCatalogHost } from '#shared/execution-host/execution-host'
import type { WorkspaceHookOwner } from '#shared/workspace-setup/hooks/workspace-hook-owner'
import type { Repo } from '#shared/repository/repo-types'
import type { ArchiveHookOverride } from '#shared/worktree/removal/archive-hook-removal-gate'
import { removeFolderSetupRunnerFiles } from '../../workspace-hooks/folder-setup-runner-files'
import { assertApprovedArchiveScript } from '../../workspace-hooks/created-worktree-setup-trust'
import { getEffectiveHooksFromConfig } from '../../workspace-hooks/effective-hook-config'
import { hasEffectiveArchiveScriptAsync } from '../../workspace-hooks/archive-hook-config-lookup'
import { ensureCompanionsDeletable } from '../../runtime/workspaces/task-folder/companion-removal-preflight'
import { readHooksFileAsync, runHook } from '../../workspace-hooks/hooks'
import type { ArchiveProjectStore } from '../../workspace-hooks/archive-project-env'
import type { HookRuntimeTarget } from '../../workspace-hooks/hook-runtime-target'
import { isWorktreePathMissing } from './worktree-removal-safety'
import { gateWorktreeRemovalOnArchiveHook } from './worktree-archive-hook-gate'
import { blockedWslDistroForPath } from '../../wsl/filesystem/wsl-unc-access-gate'
import { wslBridgeOfflineDistroOfPath } from '../../wsl/host-lifecycle/wsl-bridge-offline'

/**
 * Run a folder workspace's archive script before anything is torn down, as worktree removal does.
 * Only the host holding the folder runs it; others own no files there.
 */
export async function gateFolderWorkspaceRemovalOnArchiveHook(args: {
  store?: ArchiveProjectStore
  repo: WorkspaceHookOwner
  worktreeId: string
  displayName: string
  workspacePath?: string
  runArchive: boolean
  approvedArchiveHash?: string
  allowFailure: boolean
  /** Runs only when an archive script ran and did not refuse the removal. */
  afterArchive?: () => Promise<void>
  runtimeTarget: () => HookRuntimeTarget | undefined
}): Promise<ArchiveHookOverride | undefined> {
  const { repo } = args
  if (!args.runArchive || !isRepoOnCatalogHost(repo)) {
    return undefined
  }
  // An offline bridge project: its hook file and script are reached only through the
  // bridge, so removal skips the archive step rather than stalling on a 9P read or wsl.exe.
  if (wslBridgeOfflineDistroOfPath(args.workspacePath || repo.path)) {
    return undefined
  }
  const file = await readHooksFileAsync(repo.path)
  const hooks = getEffectiveHooksFromConfig(repo, file.hooks)
  const hookCwd = args.workspacePath || repo.path
  // An unreadable file does not matter once the workspace's folder is gone.
  if (!file.unreadable || !(await isWorktreePathMissing(hookCwd))) {
    assertApprovedArchiveScript(repo, file, args.approvedArchiveHash)
  }
  if (!hooks?.scripts.archive) {
    return undefined
  }
  const result = await runHook('archive', hookCwd, repo, repo.path, args.runtimeTarget(), {
    requireStoppedOnTimeout: args.allowFailure,
    identity: {
      worktreeId: args.worktreeId,
      displayName: args.displayName,
      ...(args.workspacePath !== undefined ? { workspacePath: args.workspacePath } : {})
    },
    hooks,
    projectStore: args.store
  })
  const override = gateWorktreeRemovalOnArchiveHook({
    worktreePath: hookCwd,
    result,
    allowFailure: args.allowFailure
  })
  await args.afterArchive?.()
  return override
}

/** Before Git, whose status would wait on a dropped drive. Left out when an archive script, which may unmount it, runs next. */
export async function refuseMountedCompanions(
  repo: Repo,
  meta: Parameters<typeof ensureCompanionsDeletable>[0],
  runArchive: boolean
): Promise<void> {
  if (process.platform === 'win32' || !meta?.taskFolderMembers) {
    return
  }
  if (!runArchive || !(await hasEffectiveArchiveScriptAsync(repo))) {
    await ensureCompanionsDeletable(meta, '', { skipFolders: true })
  }
}

/** Runner files are per launch; drop this workspace's once its processes have stopped. */
export function removeFolderWorkspaceRunnerFiles(repo: Repo, worktreeId: string): void {
  if (!isRepoOnCatalogHost(repo)) {
    return
  }
  // A stopped distro keeps its leftover runners rather than starting for cleanup.
  void blockedWslDistroForPath(repo.path)
    .then((blocked) => (blocked ? undefined : removeFolderSetupRunnerFiles(repo.path, worktreeId)))
    .catch((error: unknown) => {
      console.warn(`[hooks] could not clean setup runners in ${repo.path}:`, error)
    })
}
