import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import type { FreedForkParents } from './codex-rollout-fork-links'
import type { CodexForkIndexIncompleteReason } from './codex-rollout-history-references-contract'

/** Messages between the sweep and the worker holding its Codex fork index. */
export type CodexHistorySettings = Pick<GlobalSettings, 'codexSessionSourceHome'>
export type CodexHistoryHomes = { homes: string[]; protectedRoots: string[] }
export type CodexHistoryThread = { filePath: string; databasePath: string; archived: boolean }

export type CodexRolloutReferencesRequest =
  | { id: number; op: 'scan'; homes: readonly string[] }
  | { id: number; op: 'refresh'; homes: readonly string[]; verifyOnly?: boolean }
  | { id: number; op: 'getIncompleteReasons' }
  | { id: number; op: 'isReferenced'; rolloutId: string }
  | { id: number; op: 'hasAttachedChild'; threadId: string }
  | { id: number; op: 'forget'; rolloutId: string; threadId?: string | null }
  | {
      id: number
      op: 'readHistoryThread'
      home: string
      sessionId: string
      sqliteHomeEnv: string | null
    }
  | { id: number; op: 'resolveHistoryCommand' }
  | {
      id: number
      op: 'listHistoryHomes'
      settings: CodexHistorySettings
      additionalHomes: readonly string[]
    }
  | {
      id: number
      op: 'isHistoryThreadSafe'
      thread: CodexHistoryThread
      home: string
      sessionId: string
      ownership: CodexHistoryHomes
    }
  | { id: number; op: 'save' }
  | { op: 'abort' }

export type CodexRolloutReferencesResponse =
  | {
      id: number
      ok: true
      value:
        | boolean
        | string
        | FreedForkParents
        | readonly CodexForkIndexIncompleteReason[]
        | CodexHistoryThread
        | CodexHistoryHomes
        | null
        | undefined
    }
  | { id: number; ok: false; name: string; message: string }

export type CodexRolloutReferencesWorkerData = { cachePath: string }
