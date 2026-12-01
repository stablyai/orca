import type { OwnFolderUnlink } from './codex-rollout-folder-stamps'
import type { RefreshBlockState, RelistOutcome } from './codex-rollout-folder-relists'

export type RefreshOutcome = RelistOutcome
export type { RefreshBlockState }

/**
 * Which rollouts other rollouts read their history prefix from (`session_meta.history_base`); a
 * forked chat stores only its own turns and reads the rest from its parent's file. One per sweep.
 */
export type CodexRolloutHistoryReferences = {
  /** Reads every folder of these homes not read yet. False: a folder or read failed. */
  prepare(homes: readonly string[]): Promise<boolean>
  /**
   * `prepare`, then re-lists the folders a new or newly archived rollout lands in, when they
   * changed. Distinguishes `relistCap` from other incomplete reads.
   */
  refresh(homes: readonly string[]): Promise<RefreshOutcome>
  /** Whether `refresh` or an unlink in `targetFolders` would be refused now by the sweep caps. */
  refreshBlocked(
    homes: readonly string[],
    targetFolders?: readonly string[]
  ): Promise<RefreshBlockState>
  /** Also reads again any deleted fork of it that came back under a name it was deleted from. */
  isReferenced(rolloutId: string): Promise<boolean>
  /**
   * Drops a deleted rollout; returns the parent it was the last fork of. `paths`: every name it
   * could come back under (each home, plain or packed).
   */
  forget(rolloutId: string, paths: readonly string[]): Promise<string | null>
  /** Marks folders mutated by our own unlinks and drops those names from cached listings. */
  noteUnlinked(unlinks: readonly OwnFolderUnlink[]): Promise<void> | void
  save(): Promise<void>
}

/** Messages between the sweep and the worker holding its Codex fork index. */
export type CodexRolloutReferencesRequest =
  | { id: number; op: 'prepare' | 'refresh'; homes: readonly string[] }
  | {
      id: number
      op: 'refreshBlocked'
      homes: readonly string[]
      targetFolders?: readonly string[]
    }
  | { id: number; op: 'isReferenced'; rolloutId: string }
  | { id: number; op: 'forget'; rolloutId: string; paths: readonly string[] }
  | { id: number; op: 'noteUnlinked'; unlinks: readonly OwnFolderUnlink[] }
  | { id: number; op: 'save' }
  | { op: 'abort' }

export type CodexRolloutReferencesResponse =
  | { id: number; ok: true; value: boolean | string | null | undefined }
  | { id: number; ok: false; name: string; message: string }

export type CodexRolloutReferencesWorkerData = { cachePath: string }
