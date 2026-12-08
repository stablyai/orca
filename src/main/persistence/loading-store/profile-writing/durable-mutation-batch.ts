import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import {
  savedSessionPartitionIds,
  type WorkspaceSessionPartitionId
} from '../../../../shared/workspace-session/teammate-homes-session-partition'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { profileStateWriterFailureOutcome } from '../../profile-state/writer/profile-state-writer-errors'
import { assignWorkspaceSessionPartition } from '../../terminal-topology/pane-ownership/terminal-topology-membership'
import type { PartitionHeldLayout } from '../workspace-sessions/held-layouts'
import type { DurableMutationBatchRunner } from './durable-mutation-single'
import type {
  AdmittedDurableMutation,
  PrimaryStateWriteOperationsContext,
  QueuedDurableMutationBatch,
  QueuedDurableMutationEntry
} from './primary-state-write-context'
import {
  stopAfterFailedPrimaryStateMutation,
  type PrimaryStateWriteOperationsRuntime
} from './primary-state-write-runtime'
import { writeToDiskSync } from './primary-state-write-sync'

/** Bound group-commit batches by count and apply time so bursts yield without blocking main. */
export const MAX_DURABLE_MUTATION_BATCH_SIZE = 64
export const MAX_DURABLE_MUTATION_BATCH_APPLY_MS = 50

type PartitionRefSnapshot = {
  local: WorkspaceSessionState
  remote: Map<WorkspaceSessionPartitionId, WorkspaceSessionState>
  held: Map<WorkspaceSessionPartitionId, PartitionHeldLayout>
}

type AppliedBatchEntry = {
  entry: QueuedDurableMutationEntry
  mutation: AdmittedDurableMutation
}

type CommitChunkFailure = {
  error: unknown
  replayEntries: readonly QueuedDurableMutationEntry[]
}

function capturePartitionRefs(runtime: PrimaryStateWriteOperationsRuntime): PartitionRefSnapshot {
  const remote = new Map<WorkspaceSessionPartitionId, WorkspaceSessionState>()
  const byHost = runtime.state.workspaceSessionsByHostId
  if (byHost) {
    for (const hostId of savedSessionPartitionIds(byHost)) {
      if (hostId === LOCAL_EXECUTION_HOST_ID) {
        continue
      }
      const session = byHost[hostId]
      if (session !== undefined) {
        remote.set(hostId, session)
      }
    }
  }
  return { local: runtime.state.workspaceSession, remote, held: new Map(runtime.heldLayouts) }
}

function partitionRefsChanged(
  runtime: PrimaryStateWriteOperationsRuntime,
  before: PartitionRefSnapshot
): boolean {
  if (runtime.state.workspaceSession !== before.local) {
    return true
  }
  const byHost = runtime.state.workspaceSessionsByHostId
  for (const [hostId, session] of before.remote) {
    if (byHost?.[hostId] !== session) {
      return true
    }
  }
  if (runtime.heldLayouts.size !== before.held.size) {
    return true
  }
  for (const [hostId, views] of before.held) {
    if (runtime.heldLayouts.get(hostId) !== views) {
      return true
    }
  }
  return false
}

function restorePartitionRefs(
  runtime: PrimaryStateWriteOperationsRuntime,
  before: PartitionRefSnapshot
): void {
  if (runtime.state.workspaceSession !== before.local) {
    assignWorkspaceSessionPartition(runtime.state, LOCAL_EXECUTION_HOST_ID, before.local)
  }
  for (const [hostId, session] of before.remote) {
    if (runtime.state.workspaceSessionsByHostId?.[hostId] !== session) {
      assignWorkspaceSessionPartition(runtime.state, hostId, session)
    }
  }
  runtime.heldLayouts.clear()
  for (const [hostId, views] of before.held) {
    runtime.heldLayouts.set(hostId, views)
  }
}

export function canJoinDurableMutationBatch(
  batch: QueuedDurableMutationBatch | undefined,
  keepOnWriteFailure: boolean
): batch is QueuedDurableMutationBatch {
  return (
    batch !== undefined &&
    batch.keepOnWriteFailure === keepOnWriteFailure &&
    batch.entries.length < MAX_DURABLE_MUTATION_BATCH_SIZE
  )
}

async function commitAppliedChunk(
  context: PrimaryStateWriteOperationsContext,
  applied: readonly AppliedBatchEntry[],
  runner: DurableMutationBatchRunner
): Promise<CommitChunkFailure | null> {
  const { runtime } = context
  const requiredGeneration = runtime.writeGeneration
  try {
    const captured = runtime.profileStateAuthority?.asynchronous
      ? await runner.writeAsync()
      : writeToDiskSync(context, { expectedGeneration: requiredGeneration })
    if (!captured || runtime.lastDurableWriteGeneration < requiredGeneration) {
      throw new Error('Profile mutation changed while preparing its durable snapshot')
    }
  } catch (error) {
    if (profileStateWriterFailureOutcome(error) !== 'indeterminate') {
      const hasRollback = applied.some(({ mutation }) => mutation.rollback !== undefined)
      if (hasRollback) {
        try {
          runner.runAdmittedCallback('rollback', () => {
            for (let index = applied.length - 1; index >= 0; index--) {
              applied[index]!.mutation.rollback?.()
            }
          })
        } catch (rollbackError) {
          await stopAfterFailedPrimaryStateMutation(runtime, rollbackError)
          for (const { entry } of applied) {
            entry.reject(rollbackError)
          }
          throw rollbackError
        }
      }
      const replayEntries: QueuedDurableMutationEntry[] = []
      for (const { entry, mutation } of applied) {
        if (mutation.persist === false) {
          replayEntries.push(entry)
        } else {
          entry.reject(error)
        }
      }
      return { error, replayEntries }
    }
    for (const { entry } of applied) {
      entry.reject(error)
    }
    return { error, replayEntries: [] }
  }
  for (const { mutation } of applied) {
    mutation.resolve()
  }
  return null
}

/** Apply opt-in batchable mutations in FIFO order in bounded chunks, persisting once per chunk. */
export async function executeDurableMutationBatch(
  context: PrimaryStateWriteOperationsContext,
  batch: QueuedDurableMutationBatch,
  runner: DurableMutationBatchRunner
): Promise<void> {
  const { runtime } = context
  if (context.queuedMutationBatch === batch) {
    context.queuedMutationBatch = undefined
  }
  if (batch.pendingSnapshotFileWork) {
    try {
      await batch.pendingSnapshotFileWork
    } catch (error) {
      for (const entry of batch.entries) {
        entry.reject(error)
      }
      throw error
    }
  }
  let cursor = 0
  let hasWriteError = false
  let firstWriteError: unknown
  while (cursor < batch.entries.length) {
    try {
      if (runtime.fatalMutationError) {
        throw runtime.fatalMutationError
      }
      if (runtime.profileStateAuthority?.asynchronous) {
        runtime.profileStateAuthority.assertWritable()
      }
    } catch (error) {
      for (let rest = cursor; rest < batch.entries.length; rest++) {
        batch.entries[rest]!.reject(error)
      }
      throw error
    }
    const applied: AppliedBatchEntry[] = []
    let needsWrite = false
    const chunkStartedAt = Date.now()
    let chunkEntries = 0
    while (cursor < batch.entries.length) {
      if (chunkEntries > 0 && Date.now() - chunkStartedAt >= MAX_DURABLE_MUTATION_BATCH_APPLY_MS) {
        break
      }
      const entry = batch.entries[cursor]!
      const beforeRefs = needsWrite ? capturePartitionRefs(runtime) : null
      const dirtyBefore =
        needsWrite && runtime.dirtyProfileStateDomains
          ? new Set(runtime.dirtyProfileStateDomains)
          : null
      const generationBefore = runtime.writeGeneration
      let mutation: AdmittedDurableMutation
      try {
        mutation = entry.admit((callback) =>
          runner.runAdmittedCallback('mutate', callback, (result) => result)
        )
      } catch (error) {
        if (needsWrite && beforeRefs) {
          runtime.dirtyProfileStateDomains = dirtyBefore
          runtime.writeGeneration = generationBefore
          if (partitionRefsChanged(runtime, beforeRefs)) {
            runner.runAdmittedCallback('rollback', () => restorePartitionRefs(runtime, beforeRefs))
          }
          // Persist the clean prefix that applied before the throwing entry so those entries are not lost.
          const prefixFailure = await commitAppliedChunk(context, applied, runner).catch(() => null)
          if (prefixFailure) {
            for (const replayEntry of prefixFailure.replayEntries) {
              replayEntry.reject(prefixFailure.error)
            }
          }
        }
        await stopAfterFailedPrimaryStateMutation(runtime, error)
        entry.reject(error)
        const finalized = new Error('Cannot mutate finalized profile persistence')
        for (let rest = cursor + 1; rest < batch.entries.length; rest++) {
          batch.entries[rest]!.reject(finalized)
        }
        throw error
      }
      cursor++
      chunkEntries++
      const skipPersist =
        mutation.persist === false ||
        (mutation.persist === 'if-dirty' &&
          !needsWrite &&
          runtime.lastDurableWriteGeneration >= runtime.writeGeneration)
      if (!needsWrite && skipPersist) {
        mutation.resolve()
        continue
      }
      if (mutation.persist !== false) {
        needsWrite = true
        // Advance immediately so later mutations in the same chunk see non-durable state.
        runtime.writeGeneration++
      }
      applied.push({ entry, mutation })
    }
    if (!needsWrite) {
      continue
    }
    const failure = await commitAppliedChunk(context, applied, runner)
    if (failure) {
      if (!hasWriteError) {
        hasWriteError = true
        firstWriteError = failure.error
      }
      if (failure.replayEntries.length > 0) {
        batch.entries.splice(cursor, 0, ...failure.replayEntries)
      }
    }
  }
  if (hasWriteError) {
    throw firstWriteError
  }
}
