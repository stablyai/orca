// Separate WSL journals prevent older builds from interpreting these records as SSH moves.
import {
  WSL_MOVE_CUTOVER_PHASES,
  isWslMoveCutoverFinished,
  parseWslMoveCutover,
  type WslMoveCutover
} from '../../../../shared/wsl-move/wsl-move-cutover'
import { isRecord } from '../../../../shared/orcad-migration/orcad-migration-manifest-fields'
import { assertOrcadMigrationManifestDigest } from '../../../orcad/migration/orcad-migration-manifest-digest'
import {
  createMigrationJournalDirectory,
  orderMigrationJournalChain
} from '../../migrating-orcad-catalog/cutover-journals/migration-journal-directory'
import { assertWslMoveManifestFits } from '../manifest-scope/wsl-move-manifest-budget'
import { assertWslMoveUpdate } from './wsl-move-cutover-update'

export class WslMoveJournalUnreadableError extends Error {
  constructor(detail: string) {
    super(`The WSL move journal cannot be read, so the moving projects stay fenced: ${detail}`)
    this.name = 'WslMoveJournalUnreadableError'
  }
}

const changeListeners = new Set<(userDataPath: string) => void>()

/** Subscribe after durable writes/removals; returns unsubscribe. */
export function onWslMoveJournalChange(listener: (userDataPath: string) => void): () => void {
  changeListeners.add(listener)
  return () => changeListeners.delete(listener)
}

const journals = createMigrationJournalDirectory({
  directoryName: 'orcad-migration-cutovers-wsl',
  // Journals embed catalog/session manifests; blobs use a separate channel.
  maxFileBytes: 16 * 1024 * 1024,
  parse: parseVerifiedWslMoveCutover,
  unreadable: (detail) => new WslMoveJournalUnreadableError(detail),
  sweepOrphanedTemporaries: true,
  onChange: (userDataPath) => {
    for (const listener of changeListeners) {
      listener(userDataPath)
    }
  }
})

export function wslMoveJournalDirectory(userDataPath: string): string {
  return journals.directory(userDataPath)
}

/** Detached copies prevent callers from changing future write comparisons. */
export function listWslMoveCutovers(userDataPath: string): WslMoveCutover[] {
  return journals.list(userDataPath).map((cutover) => structuredClone(cutover))
}

/** Shared cache for hot read-only scans; never mutate. */
export function scanWslMoveCutovers(userDataPath: string): readonly Readonly<WslMoveCutover>[] {
  return journals.list(userDataPath)
}

/** Recompute the manifest digest to reject scope edits. */
function parseVerifiedWslMoveCutover(value: unknown): WslMoveCutover {
  const cutover = parseWslMoveCutover(value)
  // Verify raw fields: parsing drops fields signed by newer builds.
  assertOrcadMigrationManifestDigest(isRecord(value) ? value.manifest : undefined)
  return cutover
}

function orderWslMoveCutoverChain<T extends Readonly<WslMoveCutover>>(
  entries: readonly T[],
  journalKey: string
): T[] {
  return orderMigrationJournalChain(
    entries.filter((cutover) => cutover.journalKey === journalKey),
    (detail) => new WslMoveJournalUnreadableError(detail),
    journalKey
  )
}

/** Oldest-first delta chain; forks and gaps fail closed. */
export function listWslMoveCutoverChain(
  userDataPath: string,
  journalKey: string
): WslMoveCutover[] {
  return orderWslMoveCutoverChain(scanWslMoveCutovers(userDataPath), journalKey).map((cutover) =>
    structuredClone(cutover)
  )
}

/** Durably advance one phase at a time; only a finished chain head permits a new distro move. */
export function writeWslMoveCutover(userDataPath: string, cutover: WslMoveCutover): void {
  const parsed = parseVerifiedWslMoveCutover(cutover)
  const all = scanWslMoveCutovers(userDataPath)
  // Migration-ID filenames must never conflate two distros.
  if (
    all.some(
      (entry) => entry.migrationId === parsed.migrationId && entry.journalKey !== parsed.journalKey
    )
  ) {
    throw new Error('wsl_move_id_in_use')
  }
  const chain = orderWslMoveCutoverChain(all, parsed.journalKey)
  const existing = chain.find((entry) => entry.migrationId === parsed.migrationId)
  const head = chain.at(-1)
  // A stale writer must not recreate a removed fence.
  if (!existing && parsed.phase !== 'prepared') {
    throw new Error('wsl_move_record_missing')
  }
  if (!existing && parsed.rewrittenStores.length > 0) {
    throw new Error('wsl_move_ledger_changed')
  }
  if (!existing && parsed.terminalRestoreHints !== undefined) {
    throw new Error('wsl_move_restore_hints_changed')
  }
  if (!existing) {
    // New moves only: a record already on disk must stay resumable whatever its size.
    assertWslMoveManifestFits(parsed.manifest)
  }
  if (existing) {
    assertWslMoveUpdate(existing, parsed, head)
    // A clear can race any async step, including a phase advance written from an older image.
    for (const key of ['skippedProfileIds', 'googleExcludedProfileIds'] as const) {
      const previous = existing.browserCookieCopy?.[key]
      if (previous?.length) {
        const outcome = parsed.browserCookieCopy ?? existing.browserCookieCopy!
        parsed.browserCookieCopy = {
          ...outcome,
          [key]: [...new Set([...previous, ...(outcome[key] ?? [])])]
        }
      }
    }
  } else if (!head) {
    if (parsed.supersedesMigrationId !== undefined) {
      throw new Error('wsl_move_must_extend_its_chain')
    }
  } else {
    if (!isWslMoveCutoverFinished(head)) {
      throw new Error('wsl_move_already_in_flight')
    }
    if (parsed.supersedesMigrationId !== head.migrationId) {
      throw new Error('wsl_move_must_extend_its_chain')
    }
  }
  journals.write(userDataPath, parsed)
}

// Before quiesce, removing the fence cannot lose destination state.
const REMOVABLE_IN_FLIGHT_PHASES: ReadonlySet<WslMoveCutover['phase']> = new Set([
  'prepared',
  'source-fenced'
])

/** Retain unfinished fences after quiesce until resume or a cancel proves the destination empty. */
export function removeWslMoveCutover(userDataPath: string, migrationId: string): void {
  const all = scanWslMoveCutovers(userDataPath)
  const record = all.find((entry) => entry.migrationId === migrationId)
  if (
    record &&
    !REMOVABLE_IN_FLIGHT_PHASES.has(record.phase) &&
    !isWslMoveCutoverFinished(record)
  ) {
    throw new Error('wsl_move_in_flight')
  }
  removeNewestInChain(userDataPath, all, record)
}

/**
 * Only the newest move of a distro goes: a later move names this one as what it supersedes, so
 * removing it would break the chain and leave every project of that distro unreadable.
 */
function removeNewestInChain(
  userDataPath: string,
  all: readonly Readonly<WslMoveCutover>[],
  record: Readonly<WslMoveCutover> | undefined
): void {
  if (!record) {
    return
  }
  if (orderWslMoveCutoverChain(all, record.journalKey).at(-1)?.migrationId !== record.migrationId) {
    throw new Error('wsl_move_superseded')
  }
  journals.remove(userDataPath, record.migrationId)
}

/**
 * Resets a move that never reached `destination-committed`; the caller has proved the destination
 * holds no commit of it (wsl-move-reset). Its fence and session freeze lift with the record.
 */
export function removeUncommittedWslMoveCutover(userDataPath: string, migrationId: string): void {
  const all = scanWslMoveCutovers(userDataPath)
  const record = all.find((entry) => entry.migrationId === migrationId)
  if (
    record &&
    WSL_MOVE_CUTOVER_PHASES.indexOf(record.phase) >=
      WSL_MOVE_CUTOVER_PHASES.indexOf('destination-committed')
  ) {
    throw new Error('wsl_move_committed')
  }
  removeNewestInChain(userDataPath, all, record)
}

/**
 * "Use on this computer again": drops a committed move so its retained source rows show again as
 * they were before it. Its fence, retained marks (reconcile) and stale-window re-apply end with it.
 */
export function removeCommittedWslMoveCutover(userDataPath: string, migrationId: string): void {
  const all = scanWslMoveCutovers(userDataPath)
  const record = all.find((entry) => entry.migrationId === migrationId)
  if (
    record &&
    WSL_MOVE_CUTOVER_PHASES.indexOf(record.phase) <
      WSL_MOVE_CUTOVER_PHASES.indexOf('destination-committed')
  ) {
    throw new Error('wsl_move_not_committed')
  }
  removeNewestInChain(userDataPath, all, record)
}
