import type { RemoteOpKind } from '@/lib/source-control/actions/source-control-primary-action-types'
import type { GitStatusEntry } from '#shared/git/status/git-status-types'

type AbortActionErrorKind = 'abort_merge' | 'abort_rebase'
type SourceControlActionErrorKind = RemoteOpKind | AbortActionErrorKind
type SourceControlRecoveryStatusEntry = Pick<GitStatusEntry, 'path' | 'status' | 'area'>

const SOURCE_CONTROL_ACTION_ERROR_ENTRY_SNAPSHOT_LIMIT = 120

export type SourceControlActionError = {
  kind: SourceControlActionErrorKind
  message: string
  rawError: string
  /** It may have been done: `message` says so and nothing may tell to repeat it. */
  outcomeUnknown?: boolean
  syncPushStage?: boolean
  branchName?: string | null
  worktreePath?: string | null
  entriesSnapshot?: SourceControlRecoveryStatusEntry[]
  entriesSnapshotTotalCount?: number
  sequence?: number
}

type SourceControlRecoveryEntrySnapshot = {
  entries: SourceControlRecoveryStatusEntry[]
  totalCount: number
}

export function captureSourceControlRecoveryEntrySnapshot(
  entries: readonly SourceControlRecoveryStatusEntry[]
): SourceControlRecoveryEntrySnapshot {
  return {
    entries: entries.slice(0, SOURCE_CONTROL_ACTION_ERROR_ENTRY_SNAPSHOT_LIMIT),
    totalCount: entries.length
  }
}
