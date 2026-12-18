// Commit a multi-partition chat-tab batch in one durable write with per-partition rollback.

import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import type { BatchableDurableProfileStateMutation } from '../../loading-store/store-runtime-state'
import {
  keepPartitionHeldLayout,
  partitionHeldLayoutOf
} from '../../loading-store/workspace-sessions/held-layouts'
import {
  applyChatTabBatchToSession,
  type BatchedChatTabRefusal,
  type BatchedChatTabStep
} from '../pane-admission/chat-tab-batch-admission'
import { assignWorkspaceSessionPartition } from '../pane-ownership/terminal-topology-membership'
import { traced, type TerminalTopologyCommitContext } from '../terminal-topology-commit'
import { keepFrozen } from './layout-command-commit'
import { writeRestorable } from './restorable-write'

export type ChatTabBatchOutcome = {
  refused: BatchedChatTabRefusal[]
  written: boolean
}

/** Apply per-partition chat-tab batches in one durable write and return per-step refusals. */
export function applyChatTabBatch(
  batches: readonly {
    hostId: WorkspaceSessionPartitionId
    steps: readonly BatchedChatTabStep[]
  }[],
  context: TerminalTopologyCommitContext
): () => BatchableDurableProfileStateMutation<ChatTabBatchOutcome> {
  return traced<ChatTabBatchOutcome>(
    'apply_layout',
    () => {
      const { editorViews } = context
      const changes = batches.map(({ hostId, steps }) => ({
        hostId,
        change: applyChatTabBatchToSession(
          hostId,
          context.getSession(hostId),
          steps,
          editorViews && partitionHeldLayoutOf(editorViews, hostId)
        )
      }))
      const refused = changes.flatMap(({ change }) => change.value)
      const viewRestores = changes.flatMap(({ hostId, change }) =>
        editorViews && change.views
          ? [keepPartitionHeldLayout(editorViews, hostId, change.views)]
          : []
      )
      const writtenHostIds: WorkspaceSessionPartitionId[] = []
      const sessionRestores = changes.flatMap(({ hostId, change }) => {
        if (!change.session) {
          return []
        }
        writtenHostIds.push(hostId)
        return [
          writeRestorable(
            () => context.getSession(hostId),
            (next) =>
              context.markDirty(assignWorkspaceSessionPartition(context.state, hostId, next)),
            keepFrozen(hostId, change.session, context)
          )
        ]
      })
      const writtenWorkspaces = new Map(
        changes.flatMap(({ hostId, change }) =>
          change.session && change.workspaces?.size ? [[hostId, change.workspaces] as const] : []
        )
      )
      if (sessionRestores.length === 0 && viewRestores.length === 0) {
        return {
          value: { refused, written: false },
          persist: false,
          writtenHostIds: [],
          writtenWorkspaces
        }
      }
      if (sessionRestores.length === 0) {
        return {
          value: { refused, written: false },
          persist: false,
          rollback: () => viewRestores.forEach((restore) => restore()),
          writtenHostIds,
          writtenWorkspaces
        }
      }
      const restores = [...viewRestores, ...sessionRestores]
      return {
        value: { refused, written: true },
        rollback: () => restores.forEach((restore) => restore()),
        writtenHostIds,
        writtenWorkspaces
      }
    },
    // Per-tab refusals do not reject the remaining batch.
    () => undefined
  )
}
