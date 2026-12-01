import { invalidateDeletedAiVaultSessionPaths } from '../../../ai-vault/deletion/host-session-delete'
import { rolloutStem } from './codex-rollout-names'
import { forgetCodexHistoryDiskUsage } from '../disk-usage/codex-history-disk-usage'
import { isOpenInCodex, sweepStaleCodexWriterLocks } from './codex-rollout-writer-lock'
import {
  createCodexRolloutHistoryReferences,
  type CodexRolloutHistoryReferences,
  type OwnFolderUnlink
} from './codex-rollout-history-references'
import { codexRolloutHistoryCachePath } from './codex-rollout-history-references-client'
import type { RolloutHomes } from './codex-rollout-protected-roots'
import {
  prepareRolloutForDeletion,
  unlinkPreparedRollout,
  type CodexRolloutDeleteKeptReason,
  type DeleteResult,
  type NoteRolloutKept,
  type PreparedRollout,
  type RolloutTarget
} from './codex-rollout-batch-delete-step'

export type { CodexRolloutDeleteKeptReason }

// Refresh fork references once per batch so unlinks in recent/archive folders do not re-list
// those folders per file while still discovering forks created between batches.
const DELETE_BATCH_SIZE = 64

/**
 * Deletes each Codex rollout under every name it has in the listed homes, for good. `shouldDelete` is
 * asked once per distinct file right before removal; false keeps every name of that rollout. A
 * rollout another rollout reads its history from stays, unless that one goes first in this batch.
 */
export async function deleteCodexRolloutsPermanently(
  targets: readonly RolloutTarget[],
  shouldDelete: (target: RolloutTarget) => Promise<boolean>,
  listHomes: () => Promise<RolloutHomes>,
  // A sweep shares one across its batches and saves it; alone, this call saves its own.
  sweepReferences?: CodexRolloutHistoryReferences,
  // The cheap part of `shouldDelete`, asked once more right before the unlink.
  stillAllowed: () => Promise<boolean> = async () => true,
  noteKept?: NoteRolloutKept,
  sweptLockDirs?: Set<string>
): Promise<DeleteResult> {
  const result: DeleteResult = { deleted: 0, failed: 0, freedBytes: 0 }
  const deletedPaths: string[] = []
  const references =
    sweepReferences ?? createCodexRolloutHistoryReferences(codexRolloutHistoryCachePath())
  try {
    // Sweep stale writer locks once and do the first full reference read before any deletion hold.
    await listHomes()
      .then(async ({ homes }) => {
        const stems = targets
          .map((target) => rolloutStem(homes, target.filePath))
          .filter((stem): stem is string => stem !== null)
        await sweepStaleCodexWriterLocks(homes, stems, sweptLockDirs)
        for (const stem of stems) {
          if (!(await isOpenInCodex(homes, stem))) {
            await references.prepare(homes)
            return
          }
        }
      })
      .catch((error: unknown) => {
        if (error instanceof Error && error.name === 'AbortError') {
          throw error
        }
      })
    let pending = [...targets]
    const waiting = new Map<string, RolloutTarget[]>()
    const defer = (rolloutId: string, target: RolloutTarget): void => {
      waiting.set(rolloutId, [...(waiting.get(rolloutId) ?? []), target])
    }
    // A parent is retried once its last fork went, so a chain takes one attempt per link.
    while (pending.length > 0) {
      const released: string[] = []
      for (let start = 0; start < pending.length; start += DELETE_BATCH_SIZE) {
        const batch = pending.slice(start, start + DELETE_BATCH_SIZE)
        const batchHomes = new Set<string>()
        const ready: PreparedRollout[] = []
        for (const target of batch) {
          const prepared = await prepareRolloutForDeletion(
            target,
            listHomes,
            shouldDelete,
            references,
            result,
            defer,
            batchHomes,
            noteKept
          )
          if (prepared) {
            ready.push(prepared)
          }
        }
        if (ready.length === 0) {
          continue
        }
        const refreshOutcome = await references.refresh([...batchHomes])
        if (refreshOutcome !== 'ok') {
          noteKept?.(
            refreshOutcome === 'relistCap' ? 'relistCap' : 'forkIndexIncomplete',
            ready.length
          )
          continue
        }
        const unlinks: OwnFolderUnlink[] = []
        try {
          for (const item of ready) {
            await unlinkPreparedRollout(
              item,
              listHomes,
              stillAllowed,
              references,
              result,
              deletedPaths,
              released,
              unlinks,
              defer,
              noteKept
            )
          }
        } finally {
          if (unlinks.length > 0) {
            await Promise.resolve(references.noteUnlinked(unlinks)).catch(() => undefined)
          }
        }
      }
      pending = released.flatMap((rolloutId) => {
        const ready = waiting.get(rolloutId) ?? []
        waiting.delete(rolloutId)
        return ready
      })
    }
    for (const remaining of waiting.values()) {
      noteKept?.('forkReferenced', remaining.length)
    }
  } finally {
    if (!sweepReferences) {
      await references.save()
    }
    await invalidateDeletedAiVaultSessionPaths(deletedPaths)
    if (deletedPaths.length > 0) {
      forgetCodexHistoryDiskUsage()
    }
  }
  return result
}
