import type { WorkspaceCleanupCodexReconciliationSummary } from '../../../../shared/workspace-cleanup/workspace-cleanup-run'
import type { CodexRolloutDeleteKeptCounts } from '../../../codex/history/cleanup/codex-rollout-workspace-references'
import type {
  ChatHistorySweepResult,
  GoneFolderGroupKeptCounts
} from './gone-workspace-folder-groups'

export type ChatHistorySweepKeptCounts = GoneFolderGroupKeptCounts & {
  idleGrace: number
  resumedElsewhere: number
  openInCodex: number
  noWriterLocks: number
  forkReferenced: number
  attachedChild: number
  spawnedChild: number
  forkIndexIncomplete: number
  emptyPlainWithCompressedSibling: number
  archiveRestoredDuringScan: number
  protectedRoot: number
  changedMidCheck: number
  unreadable: number
  invalidStem: number
  codexReconciliationSkipped: number
}

export type ChatHistorySweepSummary = {
  listed: number
  deleted: number
  failed: number
  freedBytes: number
  listMs: number
  transcriptsMs: number
  continued: boolean
  kept: ChatHistorySweepKeptCounts
  codexReconciliation?: WorkspaceCleanupCodexReconciliationSummary
}

const KEPT_KEYS: readonly (keyof ChatHistorySweepKeptCounts)[] = [
  'stillExists',
  'notInParent',
  'listedClaim',
  'stillAllowedFalse',
  'idleGrace',
  'resumedElsewhere',
  'openInCodex',
  'noWriterLocks',
  'forkReferenced',
  'attachedChild',
  'spawnedChild',
  'forkIndexIncomplete',
  'emptyPlainWithCompressedSibling',
  'archiveRestoredDuringScan',
  'protectedRoot',
  'changedMidCheck',
  'unreadable',
  'invalidStem',
  'codexReconciliationSkipped'
]

export function buildChatHistorySweepSummary(input: {
  listed: number
  transcripts: ChatHistorySweepResult
  groupKept: GoneFolderGroupKeptCounts
  idleGrace: number
  resumedElsewhere: number
  unreadable: number
  changedMidCheck?: number
  codexKept?: CodexRolloutDeleteKeptCounts
  listMs?: number
  transcriptsMs?: number
}): ChatHistorySweepSummary {
  const { codexKept, groupKept } = input
  return {
    listed: input.listed,
    deleted: input.transcripts.deleted,
    failed: input.transcripts.failed,
    freedBytes: input.transcripts.freedBytes,
    listMs: input.listMs ?? 0,
    transcriptsMs: input.transcriptsMs ?? 0,
    continued: input.transcripts.resumeAfter !== undefined,
    kept: {
      ...groupKept,
      stillAllowedFalse: groupKept.stillAllowedFalse + (codexKept?.stillAllowedFalse ?? 0),
      idleGrace: input.idleGrace,
      resumedElsewhere: input.resumedElsewhere,
      openInCodex: codexKept?.openInCodex ?? 0,
      noWriterLocks: codexKept?.noWriterLocks ?? 0,
      forkReferenced: codexKept?.forkReferenced ?? 0,
      attachedChild: codexKept?.attachedChild ?? 0,
      spawnedChild: codexKept?.spawnedChild ?? 0,
      forkIndexIncomplete: codexKept?.forkIndexIncomplete ?? 0,
      emptyPlainWithCompressedSibling: codexKept?.emptyPlainWithCompressedSibling ?? 0,
      archiveRestoredDuringScan: codexKept?.archiveRestoredDuringScan ?? 0,
      protectedRoot: codexKept?.protectedRoot ?? 0,
      changedMidCheck: (input.changedMidCheck ?? 0) + (codexKept?.changedMidCheck ?? 0),
      unreadable: input.unreadable + (codexKept?.unreadable ?? 0),
      invalidStem: codexKept?.invalidStem ?? 0,
      codexReconciliationSkipped: codexKept?.codexReconciliationSkipped ?? 0
    },
    ...(input.transcripts.codexReconciliation
      ? { codexReconciliation: input.transcripts.codexReconciliation }
      : {})
  }
}

export function logChatHistorySweepSummary(summary: ChatHistorySweepSummary): void {
  const nonZero: Partial<ChatHistorySweepKeptCounts> = {}
  for (const key of KEPT_KEYS) {
    if (summary.kept[key] > 0) {
      nonZero[key] = summary.kept[key]
    }
  }
  console.info('[workspace-cleanup] Chat history sweep summary:', {
    listed: summary.listed,
    deleted: summary.deleted,
    failed: summary.failed,
    freedBytes: summary.freedBytes,
    listMs: summary.listMs,
    transcriptsMs: summary.transcriptsMs,
    continued: summary.continued,
    kept: nonZero,
    ...(summary.codexReconciliation ? { codexReconciliation: summary.codexReconciliation } : {})
  })
}
