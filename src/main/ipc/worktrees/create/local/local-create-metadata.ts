import { isTuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent-config'
import type { ManualOrderRankUpdate } from '../../../../../shared/worktree/metadata/created-worktree-manual-order'
import type { GitPushTarget, GitWorktreeInfo, Worktree } from '../../../../../shared/worktree/types'
import { mergeWorktree } from '../../../../workspaces/catalog/worktree-metadata-merge'
import { persistRuntimeCreatedWorktreeMeta } from '../../../../runtime/workspaces/creation/runtime-created-worktree-manual-order'
import { buildCreatedWorktreeMeta } from '../../../../workspaces/creation/worktree-create-meta'
import type { LocalWorktreeCheckout } from '../../../../workspaces/creation/worktree-create-checkout'
import {
  rollBackMaterializedTaskFolder,
  type MaterializedTaskFolder
} from '../../../../workspaces/creation/worktree-create-task-folder'
import { resolveWorktreeCreateDisplayNameRequest } from '../../../../workspaces/creation/worktree-display-name'
import { attributedSparsePresetId } from '../../../../workspaces/creation/sparse-preset-attribution'
import { normalizeSparseDirectories } from '../../../../workspaces/creation/sparse-checkout-directories'
import { releaseForgottenWorktreePaths } from '../../../../workspaces/removal/forgotten-worktree-paths'
import {
  registerCreatedWorktreeRoot,
  registerWorktreeRootsForRepo
} from '../../removal/registered-worktree-roots-cache'
import type { LocalCreateBase } from './local-create-base'
import type { LocalWorktreeCreate } from './local-create-context'
import type { LocalCreateName } from './local-create-name'

export type LocalCreateSparseCheckout = { directories: string[]; presetId: string | undefined }

export function resolveLocalCreateSparseCheckout({
  args,
  repo,
  store
}: LocalWorktreeCreate): LocalCreateSparseCheckout {
  const directories = args.sparseCheckout
    ? normalizeSparseDirectories(args.sparseCheckout.directories)
    : []
  if (args.sparseCheckout && directories.length === 0) {
    throw new Error('Sparse checkout requires at least one repo-relative directory.')
  }
  const presetId = attributedSparsePresetId(
    () => store.parts.sparsePresets.getSparsePresets(repo.id),
    repo.id,
    args.sparseCheckout?.presetId,
    directories
  )
  return { directories, presetId }
}

/** Saves the created worktree's row; a failure takes a Task Folder's checkouts down with it. */
export async function persistLocalCreate(
  create: LocalWorktreeCreate,
  created: {
    worktreeId: string
    createdAt: number
    checkout: GitWorktreeInfo
    name: LocalCreateName
    base: LocalCreateBase
    pushTarget: GitPushTarget | undefined
    sparse: LocalCreateSparseCheckout
    taskFolder: MaterializedTaskFolder | null
    anchorCheckout: Parameters<typeof rollBackMaterializedTaskFolder>[0]
    isNested: boolean
    gitWorktrees?: readonly GitWorktreeInfo[]
  }
): Promise<{ worktree: Worktree; companionManualOrderUpdates: readonly ManualOrderRankUpdate[] }> {
  const { args, repo, store, settings } = create
  const { checkout, name, base, taskFolder } = created
  const displayNameRequest = resolveWorktreeCreateDisplayNameRequest(
    args.displayName,
    args.displayNameKind,
    args.name,
    args.cliProvenance?.kind === 'created-by-cli',
    args.nameWasGenerated === true
  )
  const metaUpdates = {
    ...buildCreatedWorktreeMeta({
      request: args,
      source: 'desktop',
      repo,
      projectHostSetups: store.getProjectHostSetups(),
      settings,
      createdAt: created.createdAt,
      taskFolder,
      baseRef: base.remoteTrackingBase?.ref ?? base.baseBranch,
      branchName: name.branchName,
      checkoutExistingBranch: name.checkoutExistingBranch,
      pushTarget: created.pushTarget,
      sparseDirectories: created.sparse.directories,
      sparsePresetId: created.sparse.presetId,
      displayName: {
        requested: displayNameRequest.value,
        kind: displayNameRequest.kind,
        fallback: { requestedName: name.requestedName, sanitizedName: name.sanitizedName }
      },
      createdWithAgent: isTuiAgent(args.createdWithAgent) ? args.createdWithAgent : undefined
    }),
    creatorProvenance: { kind: 'host' as const },
    ...(args.comment ? { comment: args.comment } : {}),
    ...(args.automationProvenance ? { automationProvenance: args.automationProvenance } : {}),
    ...(args.cliProvenance ? { cliProvenance: args.cliProvenance } : {})
  }
  try {
    return create.timing.timeSync('persist_metadata', () => {
      const { meta, companionManualOrderUpdates } = persistRuntimeCreatedWorktreeMeta(
        store,
        repo,
        created.worktreeId,
        {
          manualOrder: args.manualOrder,
          manualOrderPlacement: args.manualOrderPlacement
        },
        created.createdAt,
        metaUpdates,
        created.isNested,
        created.gitWorktrees
      )
      releaseForgottenWorktreePaths(store, repo, checkout.path, taskFolder?.members)
      return { worktree: mergeWorktree(repo.id, checkout, meta), companionManualOrderUpdates }
    })
  } catch (error) {
    if (taskFolder) {
      await rollBackMaterializedTaskFolder(created.anchorCheckout, taskFolder)
    }
    throw error
  }
}

export function authorizeLocalCreateRoots(
  { repo, store, gitOptions }: LocalWorktreeCreate,
  { created, worktrees, listingComplete }: LocalWorktreeCheckout,
  taskFolder: MaterializedTaskFolder | null
): void {
  const taskFolderRoots = taskFolder
    ? [taskFolder.taskFolderRoot, ...taskFolder.members.map((member) => member.checkoutPath)]
    : []
  // Reuse complete listing roots for authorization; incomplete recovery must not replace the repo's full root set.
  if (listingComplete) {
    registerWorktreeRootsForRepo(
      store,
      repo,
      [repo.path, ...worktrees.map((worktree) => worktree.path), ...taskFolderRoots],
      gitOptions
    )
    return
  }
  // Incomplete recovery authorizes only the created root until a complete listing repopulates the cache.
  for (const root of [created.path, ...taskFolderRoots]) {
    registerCreatedWorktreeRoot(store, repo, root)
  }
}
