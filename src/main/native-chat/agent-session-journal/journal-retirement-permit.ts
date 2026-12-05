import type { JournalSqlMaintenance } from './journal-sql-maintenance'

export class JournalRetirementCancelledError extends Error {
  override readonly name: string = 'JournalRetirementCancelledError'

  constructor(readonly outcome: 'not-dispatched' | 'rolled-back' = 'not-dispatched') {
    super('legacy journal retirement was cancelled')
  }
}

export class JournalRetirementRecordsPendingError extends JournalRetirementCancelledError {
  override readonly name = 'JournalRetirementRecordsPendingError'
}

export type JournalRetirementAuthority = {
  permit: Int32Array
  signal: AbortSignal
}

export function requireJournalRetirementPermit(
  kind: JournalSqlMaintenance['kind'],
  permit: Int32Array | undefined
): void {
  if (permit) {
    return
  }
  switch (kind) {
    case 'legacy-retirement-state':
    case 'legacy-retirement-save':
    case 'legacy-retirement-reported':
    case 'legacy-originals-keep':
    case 'legacy-claims-absorb':
      throw new JournalRetirementCancelledError()
    case 'chat-discard':
    case 'compaction-complete':
    case 'compaction-state':
    case 'connector-replies-cut':
    case 'connector-replies-fill':
    case 'connector-replies-recut':
    case 'connector-replies-release':
    case 'connector-replies-retry-hold':
    case 'connector-replies-sent':
    case 'domain-retired-prune':
    case 'event-tail-prune':
    case 'fork-abort':
    case 'fork-source-hold':
    case 'fork-source-release':
    case 'fork-stage-begin':
    case 'fork-stage-page':
    case 'import-discard':
    case 'import-finish':
    case 'import-page':
    case 'legacy-compare-settle':
    case 'legacy-copy-failed':
    case 'outline-cache':
    case 'page-reclaim':
    case 'projection-state':
    case 'records-install':
    case 'stored-output-compaction':
    case 'wsl-workspace-rekey':
      break
  }
}

export function assertJournalRetirementPermit(permit: Int32Array | undefined): void {
  if (permit && Atomics.load(permit, 0) !== 1) {
    throw new JournalRetirementCancelledError()
  }
}
