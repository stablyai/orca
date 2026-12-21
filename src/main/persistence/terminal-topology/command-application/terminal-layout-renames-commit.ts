import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import type {
  CommandOf,
  LayoutRefusalCode
} from '../../../../shared/workspace-layout/workspace-layout-command-types'
import type { BatchableDurableProfileStateMutation } from '../../loading-store/store-runtime-state'
import { writeRestorable } from './restorable-write'
import { applyRenamesToSession } from '../pane-admission/pane-admission-renames'
import { traced, type TerminalTopologyCommitContext } from '../terminal-topology-commit'
import { keepFrozen } from './layout-command-commit'
import { assignWorkspaceSessionPartition } from '../pane-ownership/terminal-topology-membership'
import type { LayoutClientVisibility } from '../../../../shared/workspace-layout/client-views/workspace-layout-client-visibility'

/** Publish routed tab renames in one frame and return per-tab refusals. */
export function applyLayoutRenames(
  batches: readonly {
    hostId: WorkspaceSessionPartitionId
    renames: readonly CommandOf<'renameTab'>[]
  }[],
  context: TerminalTopologyCommitContext,
  visibility?: LayoutClientVisibility
): () => BatchableDurableProfileStateMutation<
  { rename: CommandOf<'renameTab'>; code: LayoutRefusalCode }[]
> {
  return traced(
    'apply_layout',
    () => {
      const changes = batches.map(({ hostId, renames }) => ({
        hostId,
        change: applyRenamesToSession(hostId, context.getSession(hostId), renames, visibility)
      }))
      const refused = changes.flatMap(({ change }) => change.value)
      const restores = changes.flatMap(({ hostId, change }) =>
        change.session
          ? [
              writeRestorable(
                () => context.getSession(hostId),
                (value) =>
                  context.markDirty(assignWorkspaceSessionPartition(context.state, hostId, value)),
                keepFrozen(hostId, change.session, context)
              )
            ]
          : []
      )
      const writtenWorkspaces = new Map(
        changes.flatMap(({ hostId, change }) =>
          change.workspaces ? [[hostId, change.workspaces] as const] : []
        )
      )
      return restores.length === 0
        ? { value: refused, persist: false, writtenWorkspaces }
        : {
            value: refused,
            rollback: () => restores.forEach((restore) => restore()),
            writtenWorkspaces
          }
    },
    // Per-tab refusals do not reject the remaining write.
    () => undefined
  )
}
