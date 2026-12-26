import {
  broadcastToFullWindowsOrFallback,
  type BroadcastableWindow
} from '../../../host/full-window-broadcast-port'
import { randomUUID } from 'node:crypto'
import type { Repo } from '../../../../shared/repository/repo-types'
import type {
  CreateWorktreeProgressEvent,
  CreateWorktreeResult
} from '../../../../shared/worktree/create-types'
import { resolveWorkspaceCopyBackend } from '../../../perforce/perforce-copy-backend'
import {
  materializeFolderTaskFolder,
  persistFolderWorkspace
} from '../../../perforce/perforce-copy-companions'
import { createPerforceCopyForWorkspace } from '../../../perforce/perforce-copy-creation'
import {
  desktopPerforceSettings,
  runWithDesktopPerforceSettings
} from '../../../perforce/perforce-desktop-settings'
import type { Store } from '../../../persistence/loading-store/store'
import { hostWorktreeTargetForRepo } from '../../../persistence/host-qualified-worktree-meta'
import { taskFolderMetaFields } from '../../../runtime/workspaces/task-folder/plain-folder-task-folder-plan'
import { requireWorktreeCreateRoute } from '../../../workspaces/creation/worktree-create-execution-host-route'
import {
  invalidateAuthorizedRootsCache,
  resolveRegisteredWorktreePath
} from '../../../workspaces/authorized-roots/registered-worktree-roots-cache'
import {
  folderWorkspaceCreateMeta,
  prepareFolderWorkspaceCreateSetup
} from '../../../workspaces/creation/folder-workspace-creation'
import { mergeFolderWorkspace } from '../../../workspaces/catalog/folder-workspace-model'
import type { CreateWorktreeArgsWithSystemProvenance } from '../../../workspaces/creation/local/local-create-context'

/**
 * "Use worktree" for a folder project in a Perforce stream workspace: the new workspace is a Perforce
 * copy named after it, with its own client, instead of a second session on the project folder.
 */
export function createPerforceCopyWorkspace(
  args: CreateWorktreeArgsWithSystemProvenance,
  repo: Repo,
  store: Store,
  mainWindow: BroadcastableWindow | null
): Promise<CreateWorktreeResult> {
  return runWithDesktopPerforceSettings(store, async () => {
    // Why: route like Git's create, since a row may name its SSH owner only in `executionHostId`.
    const route = requireWorktreeCreateRoute(repo)
    // SSH paths belong to the remote host; only local paths are checked against registered roots.
    const sourceDir =
      route.kind === 'ssh' ? repo.path : await resolveRegisteredWorktreePath(repo.path, store)
    const copy = await createPerforceCopyForWorkspace({
      backend: resolveWorkspaceCopyBackend(route.kind === 'ssh' ? route.connectionId : undefined),
      repo: route.kind === 'ssh' ? { ...repo, connectionId: route.connectionId } : repo,
      sourceDir,
      workspaceName: args.name,
      stream: args.perforceCopy?.stream,
      settings: desktopPerforceSettings(store),
      onProgress: (detail) => {
        // The copy's stages report as step detail within the creating phase.
        const event: CreateWorktreeProgressEvent = {
          creationId: args.creationId,
          phase: 'creating',
          detail
        }
        broadcastToFullWindowsOrFallback(mainWindow, 'createWorktree:progress', event)
      }
    })
    const { worktreeId, summary } = copy
    const instanceId = randomUUID()
    const baseMeta = folderWorkspaceCreateMeta(args, repo, store, Date.now())
    // Why: the same companions and rollback as the runtime create, so both paths match.
    const taskFolder = await materializeFolderTaskFolder(copy, {
      store,
      repo,
      settings: store.getSettings(),
      requestedName: args.branchNameOverride || baseMeta.displayName,
      baseBranch: args.baseBranch,
      memberBaseBranches: args.memberBaseBranches,
      fallbackId: instanceId
    })
    const meta = await persistFolderWorkspace(copy, taskFolder, () =>
      store.setWorktreeMeta(hostWorktreeTargetForRepo(worktreeId, repo), {
        instanceId,
        ...baseMeta,
        ...taskFolderMetaFields(taskFolder, baseMeta.displayName),
        perforceStream: summary.stream
      })
    )
    invalidateAuthorizedRootsCache()
    const worktree = mergeFolderWorkspace(repo, worktreeId, meta)
    const setup = await prepareFolderWorkspaceCreateSetup(args, repo, store, worktree)
    return { worktree, ...setup, perforceCopy: summary }
  })
}
