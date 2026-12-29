import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import type { WorktreeMeta } from '#shared/worktree/meta-types'
import type { AppState } from '../../../types'
import {
  selectDetectedWorktreesByRepo,
  selectWorktreesByRepo
} from '../../../workspaces/catalog/workspace-record-fields'
import { applyDetectedWorktreeUpdates } from '../listing/detected-worktree-meta'
import { applyWorktreeUpdates } from './worktree-meta-update-application'

type SavedWorkspaceFieldSync = {
  trackWrite: (worktreeId: string, operation: Promise<unknown>) => void
  adopt: (
    setState: (update: (state: AppState) => AppState | Partial<AppState>) => void,
    worktreeId: string,
    hostId: ExecutionHostId,
    updates: Partial<WorktreeMeta>
  ) => void
}

/**
 * Shows a field as main saved it, for any window. During this window's own write the row already
 * shows a newer value; main announces a write before answering it, so its last word applies after that.
 */
export function createSavedWorkspaceFieldSync(): SavedWorkspaceFieldSync {
  /** This window's own writes under way, with what main last announced per host meanwhile. */
  const writes = new Map<string, { count: number; held: Map<ExecutionHostId, () => void> }>()
  return {
    trackWrite: (worktreeId, operation) => {
      const write = writes.get(worktreeId) ?? {
        count: 0,
        held: new Map<ExecutionHostId, () => void>()
      }
      writes.set(worktreeId, write)
      write.count += 1
      const settle = (): void => {
        write.count -= 1
        if (write.count === 0) {
          writes.delete(worktreeId)
          write.held.forEach((adopt) => adopt())
        }
      }
      void operation.then(settle, settle)
    },
    adopt: (setState, worktreeId, hostId, updates) => {
      const adopt = (): void =>
        setState((s) => {
          const listed = selectWorktreesByRepo(s)
          const worktreesByRepo = applyWorktreeUpdates(listed, worktreeId, updates, hostId)
          const detected = selectDetectedWorktreesByRepo(s)
          const nextDetected = applyDetectedWorktreeUpdates(detected, worktreeId, updates, hostId)
          return worktreesByRepo === listed && nextDetected === detected
            ? s
            : { worktreesByRepo, detectedWorktreesByRepo: nextDetected }
        })
      const write = writes.get(worktreeId)
      if (write) {
        write.held.set(hostId, adopt)
      } else {
        adopt()
      }
    }
  }
}
