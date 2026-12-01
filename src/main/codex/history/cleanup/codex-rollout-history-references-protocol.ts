import type { FreedForkParents } from './codex-rollout-fork-links'

/** Messages between the sweep and the worker holding its Codex fork index. */
export type CodexRolloutReferencesRequest =
  | { id: number; op: 'scan'; homes: readonly string[] }
  | { id: number; op: 'isReferenced'; rolloutId: string }
  | { id: number; op: 'hasAttachedChild'; threadId: string }
  | { id: number; op: 'isParentSafeToDelete'; homes: readonly string[]; targetFilePath: string }
  | { id: number; op: 'noteUnlinked'; dirPath: string }
  | { id: number; op: 'forget'; rolloutId: string; threadId?: string | null }
  | { id: number; op: 'save' }
  | { op: 'abort' }

export type CodexRolloutReferencesResponse =
  | { id: number; ok: true; value: boolean | FreedForkParents | undefined }
  | { id: number; ok: false; name: string; message: string }

export type CodexRolloutReferencesWorkerData = { cachePath: string }
