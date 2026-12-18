import {
  WORKTREE_CREATE_CHANNELS,
  WORKTREE_PREFETCH_CHANNELS,
  WORKTREE_REVIEW_BASE_CHANNELS,
  WORKTREE_REMOVAL_CHANNELS,
  WORKTREE_SLEEP_CHANNELS,
  WORKTREE_FORGET_CHANNELS,
  WORKTREE_BRANCH_AUTO_RENAME_RETRY_CHANNELS,
  WORKTREE_HOST_CATALOG_CHANNELS,
  WORKTREE_METADATA_CHANNELS
} from '../../shared/backend/backend-worktree-ipc-channels'
import type {
  IpcHandleRegistrar,
  registerLazyIpcHandleGroup as lazyGroup
} from './lazy-ipc-handle-group'
import type { registerWorktreeCreateHandlers } from './worktrees/create/register-worktree-create-handlers'
import type { WorktreeIpcContext } from './worktrees/worktree-ipc-context'
import { registerDetectedWorktreeHandlers } from './worktrees/listing/register-detected-worktree-handlers'
import { registerWorktreeCatalogHandlers } from './worktrees/listing/register-worktree-catalog-handlers'

export function registerWorktreeIpc(
  context: WorktreeIpcContext,
  ipc: IpcHandleRegistrar,
  registerLazyIpcHandleGroup: typeof lazyGroup,
  createHost: () => Promise<Parameters<typeof registerWorktreeCreateHandlers>[2]>
): void {
  registerWorktreeCatalogHandlers(context, ipc)
  registerDetectedWorktreeHandlers(context, ipc)
  registerLazyIpcHandleGroup(WORKTREE_HOST_CATALOG_CHANNELS, async (ipc) => {
    const { registerHostCatalogHandlers } =
      await import('./worktrees/listing/register-host-catalog-handlers')
    registerHostCatalogHandlers(context, ipc)
  })
  registerLazyIpcHandleGroup(WORKTREE_METADATA_CHANNELS, async (ipc) => {
    const { registerWorktreeMetadataHandlers } =
      await import('./worktrees/metadata/register-worktree-metadata-handlers')
    registerWorktreeMetadataHandlers(context, ipc)
  })

  registerLazyIpcHandleGroup(WORKTREE_PREFETCH_CHANNELS, async (ipc) => {
    const { registerWorktreePrefetchHandler } =
      await import('./worktrees/create/register-worktree-prefetch-handler')
    registerWorktreePrefetchHandler(context, ipc)
  })
  registerLazyIpcHandleGroup(WORKTREE_CREATE_CHANNELS, async (ipc) => {
    const { registerWorktreeCreateHandlers } =
      await import('./worktrees/create/register-worktree-create-handlers')
    registerWorktreeCreateHandlers(context, ipc, await createHost())
  })
  registerLazyIpcHandleGroup(WORKTREE_REVIEW_BASE_CHANNELS, async (ipc) => {
    const { registerReviewBaseHandlers } =
      await import('./worktrees/create/register-review-base-handlers')
    registerReviewBaseHandlers(context, ipc)
  })
  registerLazyIpcHandleGroup(WORKTREE_REMOVAL_CHANNELS, async (ipc) => {
    const { registerWorktreeRemovalHandlers } =
      await import('./worktrees/removal/register-worktree-removal-handlers')
    registerWorktreeRemovalHandlers(context, ipc)
  })
  registerLazyIpcHandleGroup(WORKTREE_SLEEP_CHANNELS, async (ipc) => {
    const { registerWorktreeSleepHandlers } =
      await import('./worktrees/sleep/register-worktree-sleep-handlers')
    registerWorktreeSleepHandlers(context, ipc)
  })
  registerLazyIpcHandleGroup(WORKTREE_FORGET_CHANNELS, async (ipc) => {
    const { registerWorktreeForgetHandlers } =
      await import('./worktrees/removal/register-worktree-forget-handlers')
    registerWorktreeForgetHandlers(context, ipc)
  })
  registerLazyIpcHandleGroup(WORKTREE_BRANCH_AUTO_RENAME_RETRY_CHANNELS, async (ipc) => {
    const { registerBranchAutoRenameRetryHandlers } =
      await import('./worktrees/metadata/register-branch-auto-rename-retry-handlers')
    registerBranchAutoRenameRetryHandlers(context, ipc)
  })
}
