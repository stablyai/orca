import { rm, unlink } from 'node:fs/promises'
import { basename, join } from 'node:path'
import type { AiVaultAgent } from '../../../../shared/ai-vault/contracts/ai-vault-types'
import { invalidateDeletedAiVaultSessionPaths } from '../../../ai-vault/deletion/host-session-delete'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { resolveOrcaManagedCodexHomePath } from '../../configuration/homes/codex-home-paths'
import { rolloutNames, rolloutStem } from './codex-rollout-names'
import { freedBytesOf, readName, readNames, type NameState } from './codex-rollout-name-states'
import { holdCodexRolloutForDeletion } from '../rollouts/codex-rollout-deletion-guard'
import { isEmptyLegacyCopyName, legacyCopyAsideNames } from './codex-rollout-legacy-copy-names'
import { forgetCodexHistoryDiskUsage } from '../disk-usage/codex-history-disk-usage'
import {
  createCodexWriterLockSweepState,
  isOpenInCodex,
  sweepStaleCodexWriterLocks,
  type CodexWriterLockSweepState
} from './codex-rollout-writer-lock'
import { codexPhysicalRolloutId } from '../../../native-chat/transcript-history/codex/codex-rollout-history-source'
import {
  createCodexRolloutHistoryReferences,
  type CodexRolloutHistoryReferences,
  type OwnFolderUnlink
} from './codex-rollout-history-references'
import { codexRolloutHistoryCachePath } from './codex-rollout-history-references-client'
import {
  isOutsideProtectedRoots,
  resolveProtectedRoots,
  type ProtectedRoot,
  type RolloutHomes
} from './codex-rollout-protected-roots'

type RolloutTarget = { agent: AiVaultAgent; filePath: string }
type DeleteResult = { deleted: number; failed: number; freedBytes: number }

export type CodexRolloutDeleteKeptReason =
  | 'openInCodex'
  | 'forkIndexIncomplete'
  | 'forkReferenced'
  | 'relistCap'
  | 'protectedRoot'
  | 'changedDuringSweep'
  | 'alreadyGone'

type NoteRolloutKept = (reason: CodexRolloutDeleteKeptReason, count?: number) => void
type RemoveNameOutcome = 'removed' | 'protected' | 'absent'
type DeleteOutcome = 'done' | { referencedId: string }

function isAbortError(error: unknown, signal?: AbortSignal): boolean {
  return Boolean(signal?.aborted || (error instanceof Error && error.name === 'AbortError'))
}

async function removeName(
  path: string,
  realFolder: string,
  protectedRoots: readonly ProtectedRoot[],
  unlinks: OwnFolderUnlink[]
): Promise<RemoveNameOutcome> {
  try {
    if (!(await isOutsideProtectedRoots(path, protectedRoots))) {
      return 'protected'
    }
    // Unlink only ever removes the name: never a folder, never a link's target.
    await unlink(path)
    unlinks.push({ folder: realFolder, fileName: basename(path) })
    return 'removed'
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      return 'absent'
    }
    throw error
  }
}

async function removeCopyMarker(
  path: string,
  protectedRoots: readonly ProtectedRoot[]
): Promise<void> {
  if (await isOutsideProtectedRoots(path, protectedRoots)) {
    await rm(path, { force: true })
  }
}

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
  sweepLockState?: CodexWriterLockSweepState,
  signal?: AbortSignal
): Promise<DeleteResult> {
  const result: DeleteResult = { deleted: 0, failed: 0, freedBytes: 0 }
  const deletedPaths: string[] = []
  const lockSweepState = sweepLockState ?? createCodexWriterLockSweepState()
  const sweepAllLocks = sweepLockState !== undefined
  const references =
    sweepReferences ?? createCodexRolloutHistoryReferences(codexRolloutHistoryCachePath(), signal)

  const deleteRollout = async (
    target: RolloutTarget,
    released: string[]
  ): Promise<DeleteOutcome> => {
    signal?.throwIfAborted()
    const release = await holdCodexRolloutForDeletion(target.filePath)
    try {
      // Listed under the hold: an account added since the sweep began may already hold a link.
      const listed = await listHomes()
      const { homes } = listed
      const stem = rolloutStem(homes, target.filePath)
      if (!stem) {
        result.failed += 1
        return 'done'
      }
      if (await isOpenInCodex(homes, stem, signal, lockSweepState)) {
        noteKept?.('openInCodex')
        return 'done'
      }
      const names = [
        ...rolloutNames(homes, stem),
        ...legacyCopyAsideNames(resolveOrcaManagedCodexHomePath(), stem)
      ]
      const protectedRoots = await resolveProtectedRoots(listed, stem)
      const rolloutId = codexPhysicalRolloutId(stem)
      if (!rolloutId || !(await references.prepare(homes))) {
        noteKept?.('forkIndexIncomplete')
        return 'done'
      }
      if (await references.isReferenced(rolloutId)) {
        return { referencedId: rolloutId }
      }
      // Check external relist cap before enumerating names across all homes.
      const blockState = await references.refreshBlocked(homes)
      if (blockState === 'blocked') {
        noteKept?.('relistCap')
        return 'done'
      }
      const found = await readNames(names)
      if (found.length === 0) {
        noteKept?.('alreadyGone')
        return 'done'
      }
      if (blockState === 'checkTargetFolders') {
        const targetFolders = Array.from(new Set(found.map((state) => state.realFolder)))
        if ((await references.refreshBlocked(homes, targetFolders)) === 'blocked') {
          noteKept?.('relistCap')
          return 'done'
        }
      }
      const checked = new Set<string>()
      for (const state of found) {
        if (
          state.content === null ||
          checked.has(state.content) ||
          isEmptyLegacyCopyName(state.path, state.size)
        ) {
          continue
        }
        checked.add(state.content)
        if (!(await shouldDelete({ agent: 'codex', filePath: state.path }))) {
          return 'done'
        }
      }
      if (checked.size === 0) {
        noteKept?.('alreadyGone')
        return 'done'
      }
      const current = await readNames(names)
      const versions = new Map(found.map((state) => [state.path, state.version]))
      if (
        current.length !== found.length ||
        current.some((state) => versions.get(state.path) !== state.version)
      ) {
        noteKept?.('changedDuringSweep')
        return 'done'
      }
      const refreshOutcome = await references.refresh(homes)
      if (refreshOutcome !== 'ok') {
        noteKept?.(refreshOutcome === 'relistCap' ? 'relistCap' : 'forkIndexIncomplete')
        return 'done'
      }
      if (await references.isReferenced(rolloutId)) {
        return { referencedId: rolloutId }
      }
      if (!(await stillAllowed())) {
        noteKept?.('changedDuringSweep')
        return 'done'
      }
      const removed: NameState[] = []
      const unlinks: OwnFolderUnlink[] = []
      let keptByProtectedRoot = false
      // Links first: removing a link's target first would read as the link having changed.
      const order = [...found].sort((a, b) => Number(a.isHardLink) - Number(b.isHardLink))
      try {
        for (const { name } of order) {
          const state = await readName(name)
          if (!state) {
            continue
          }
          if (state.version !== versions.get(name.path)) {
            noteKept?.('changedDuringSweep')
            return 'done'
          }
          if (await isOpenInCodex(homes, stem, signal, lockSweepState)) {
            noteKept?.('openInCodex')
            return 'done'
          }
          const outcome = await removeName(state.path, state.realFolder, protectedRoots, unlinks)
          if (outcome === 'removed') {
            removed.push(state)
            deletedPaths.push(state.path)
          } else if (outcome === 'protected') {
            keptByProtectedRoot = true
          }
        }
      } finally {
        result.freedBytes += freedBytesOf(removed)
        if (unlinks.length > 0) {
          await Promise.resolve(references.noteUnlinked(unlinks)).catch(() => undefined)
        }
      }
      if (removed.length === 0) {
        noteKept?.(keptByProtectedRoot ? 'protectedRoot' : 'alreadyGone')
        return 'done'
      }
      result.deleted += 1
      // A name left (in the import folder) still reads its own parent.
      if ((await readNames(names)).length === 0) {
        const freed = await references.forget(
          rolloutId,
          names.map((name) => name.path)
        )
        if (freed) {
          released.push(freed)
        }
      }
      await removeCopyMarker(
        join(resolveOrcaManagedCodexHomePath(), '.orca-session-copies', `${stem}.json`),
        protectedRoots
      ).catch(() => undefined)
    } catch (error) {
      if (isAbortError(error, signal)) {
        throw error
      }
      console.warn('[workspace-cleanup] Failed to delete Codex rollout:', target.filePath, error)
      result.failed += 1
    } finally {
      release()
    }
    return 'done'
  }

  try {
    // Sweep stale writer locks once and do the first full reference read before any deletion hold.
    await listHomes()
      .then(async ({ homes }) => {
        const stems = targets
          .map((target) => rolloutStem(homes, target.filePath))
          .filter((stem): stem is string => stem !== null)
        await sweepStaleCodexWriterLocks(homes, stems, lockSweepState, signal, sweepAllLocks)
        for (const stem of stems) {
          if (!(await isOpenInCodex(homes, stem, signal, lockSweepState))) {
            await references.prepare(homes)
            return
          }
        }
      })
      .catch((error: unknown) => {
        if (isAbortError(error, signal)) {
          throw error
        }
      })
    let pending = [...targets]
    const waiting = new Map<string, RolloutTarget[]>()
    // A parent is retried once its last fork went, so a chain takes one attempt per link.
    while (pending.length > 0) {
      const released: string[] = []
      for (const target of pending) {
        const outcome = await deleteRollout(target, released)
        if (outcome !== 'done') {
          waiting.set(outcome.referencedId, [...(waiting.get(outcome.referencedId) ?? []), target])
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
