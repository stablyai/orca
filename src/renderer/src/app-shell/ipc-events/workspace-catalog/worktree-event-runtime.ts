import {
  parseExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { activateAndRevealWorktree } from '@/lib/workspace/activation/worktree-activation'
import type { RuntimeClientEvent } from '../../../../../shared/remote-runtime/session-graph/runtime-client-events'
import { patchWorktreeSortOrderBatch } from '@/store/slices/worktrees/listing/worktree-sort-order-patch'
import { createWorktreeSortOrderPublicationBatch } from './worktree-sort-order-publication-batch'
import { useAppStore } from '@/store/index'
import { invalidateRemoteWorktreeLineage } from '@/store/slices/worktrees/metadata/worktree-lineage-readiness'
import {
  createWorktreeChangeRefreshQueue,
  type WorktreeChangeRefreshQueue
} from './worktree-change-refresh-queue'
import { createWorktreesChangedHandler, runtimeSortOrderFence } from './worktrees-changed-handler'

type WorktreeEventActivationOptions = {
  allowRuntimeEnvironment: boolean
  executionHostId?: ExecutionHostId
  isCurrent?: () => boolean
  fromOwnerRouting?: boolean
  keepFolds?: boolean
}

export type WorktreeEventRuntime = {
  worktreeChangeRefreshQueue: WorktreeChangeRefreshQueue
  activateNotifiedWorktree: (
    event: Extract<RuntimeClientEvent, { type: 'activateWorktree' }>,
    options: WorktreeEventActivationOptions
  ) => Promise<void>
}

export function createWorktreeEventRuntime(
  unsubs: (() => void)[],
  isRuntimeEnvironmentActive: () => boolean
): WorktreeEventRuntime {
  const sortOrderBatch = createWorktreeSortOrderPublicationBatch((patches) =>
    useAppStore.setState((s) => patchWorktreeSortOrderBatch(s, patches))
  )
  const refreshQueue = createWorktreeChangeRefreshQueue(
    createWorktreesChangedHandler(sortOrderBatch, isRuntimeEnvironmentActive)
  )
  let disposed = false
  const worktreeChangeRefreshQueue: WorktreeChangeRefreshQueue = {
    dispose() {
      disposed = true
      refreshQueue.dispose()
      sortOrderBatch.dispose()
    },
    enqueue(event) {
      if (disposed) {
        return
      }
      const owner = parseExecutionHostId(event.executionHostId)
      if (owner?.kind === 'runtime' && (event.sortOrderOnly !== true || event.renamed)) {
        invalidateRemoteWorktreeLineage(useAppStore.getState, owner.environmentId)
      }
      refreshQueue.enqueue(
        event.sortOrders && owner?.kind === 'runtime'
          ? { ...event, sortOrderFence: runtimeSortOrderFence(owner.environmentId) }
          : event
      )
    }
  }
  unsubs.push(worktreeChangeRefreshQueue.dispose)

  const activateNotifiedWorktree = async (
    {
      repoId,
      worktreeId,
      setup,
      startup,
      defaultTabs,
      providesInitialSurface
    }: Extract<RuntimeClientEvent, { type: 'activateWorktree' }>,
    options: WorktreeEventActivationOptions
  ): Promise<void> => {
    if (options.isCurrent?.() === false) {
      return
    }
    if (!options.allowRuntimeEnvironment && isRuntimeEnvironmentActive()) {
      // Local CLI IDs activate locally; remote stream activation follows its separate host route.
      return
    }
    const existedBeforeFetch = Boolean(
      useAppStore.getState().getKnownWorktreeById(worktreeId, options.executionHostId)
    )
    // Why: fetch first so activation can resolve the CLI-created worktree; it arrived from main, not yet in renderer state.
    await (options.executionHostId
      ? useAppStore.getState().fetchWorktrees(repoId, { executionHostId: options.executionHostId })
      : useAppStore.getState().fetchWorktrees(repoId))
    // A connection or bridge replacement during discovery revokes this navigation.
    if (options.isCurrent?.() === false) {
      return
    }
    const existsAfterFetch = Boolean(
      useAppStore.getState().getKnownWorktreeById(worktreeId, options.executionHostId)
    )
    if (options.executionHostId && !existsAfterFetch) {
      return
    }
    // Canonical activation records CLI switches in back/forward history.
    activateAndRevealWorktree(worktreeId, {
      ...(setup ? { setup } : {}),
      ...(startup ? { startup } : {}),
      ...(defaultTabs ? { defaultTabs } : {}),
      ...(providesInitialSurface ? { providesInitialSurface } : {}),
      ...(!existedBeforeFetch && existsAfterFetch ? { sidebarRevealBehavior: 'auto' } : {}),
      // Do not echo runtime-stream activation back to its host or selection can loop.
      notifyHostRuntime: false,
      ...(options.executionHostId ? { executionHostId: options.executionHostId } : {}),
      ...(options.fromOwnerRouting ? { fromOwnerRouting: true } : {}),
      ...(options.keepFolds ? { keepFolds: true } : {})
    })
  }

  return { worktreeChangeRefreshQueue, activateNotifiedWorktree }
}
