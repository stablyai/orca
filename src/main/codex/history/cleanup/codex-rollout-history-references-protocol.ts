import type { FreedForkParents } from './codex-rollout-fork-links'
import type { CodexForkIndexIncompleteReason } from './codex-rollout-history-references-contract'

/** Messages between the sweep and the worker holding its Codex fork index. */
export type CodexRolloutReferencesRequest =
  | { id: number; op: 'scan'; homes: readonly string[]; imported?: readonly string[] }
  | { id: number; op: 'refresh'; homes: readonly string[]; verifyOnly?: boolean }
  | { id: number; op: 'getIncompleteReasons' }
  | { id: number; op: 'isReferenced'; rolloutId: string }
  | { id: number; op: 'hasAttachedChild'; threadId: string }
  | { id: number; op: 'forget'; rolloutId: string; threadId?: string | null }
  | { id: number; op: 'save' }
  | { op: 'abort' }

export type CodexRolloutReferencesResponse =
  | {
      id: number
      ok: true
      value: boolean | FreedForkParents | readonly CodexForkIndexIncompleteReason[] | undefined
    }
  | { id: number; ok: false; name: string; message: string }

export type CodexRolloutReferencesWorkerData = { cachePath: string }
