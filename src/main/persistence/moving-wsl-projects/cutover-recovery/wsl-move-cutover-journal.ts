// Separate WSL journals prevent older builds from interpreting these records as SSH moves.
import {
  WSL_MOVE_CUTOVER_PHASES,
  isWslMoveCutoverFinished,
  parseWslMoveCutover,
  type WslMoveCutover
} from '../../../../shared/wsl-move/wsl-move-cutover'
import { assertOrcadMigrationManifestDigest } from '../../../orcad/migration/orcad-migration-manifest-digest'
import {
  createMigrationJournalDirectory,
  orderMigrationJournalChain
} from '../../migrating-orcad-catalog/cutover-journals/migration-journal-directory'
import { assertWslMoveManifestFits } from '../manifest-scope/wsl-move-manifest-budget'
import {
  isWslMoveDesktopRewriteRegistryComplete,
  pendingWslMoveDesktopRewriteStores
} from '../desktop-state/wsl-move-desktop-rewrite-stores'
import {
  wslMoveFinishedMoveOf,
  type WslMoveFinishedMove
} from '../quiescence/wsl-move-moved-distro-check'
import { isPlainRecord } from '../../../../shared/validation/plain-record'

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

/** A distro's moves, oldest first, from the shared cache; never mutate. */
export function scanWslMoveCutoverChain(
  userDataPath: string,
  journalKey: string
): readonly Readonly<WslMoveCutover>[] {
  return orderWslMoveCutoverChain(scanWslMoveCutovers(userDataPath), journalKey)
}

/** Recompute the manifest digest to reject scope edits. */
function parseVerifiedWslMoveCutover(value: unknown): WslMoveCutover {
  const cutover = parseWslMoveCutover(value)
  // Verify raw fields: parsing drops fields signed by newer builds.
  assertOrcadMigrationManifestDigest(isPlainRecord(value) ? value.manifest : undefined)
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

/** Return only detached metadata. Registration can yield, so settlement reads the head again. */
export function readWslMoveChainSummary(
  userDataPath: string,
  journalKey: string
): {
  headPhase: WslMoveCutover['phase'] | undefined
  finished: WslMoveFinishedMove | null
} {
  const chain = orderWslMoveCutoverChain(scanWslMoveCutovers(userDataPath), journalKey)
  const committed = WSL_MOVE_CUTOVER_PHASES.indexOf('destination-committed')
  const moves = chain
    .filter((entry) => WSL_MOVE_CUTOVER_PHASES.indexOf(entry.phase) >= committed)
    .map(({ migrationId, manifest }) => ({ migrationId, distroGuid: manifest.source.distroGuid }))
  return { headPhase: chain.at(-1)?.phase, finished: wslMoveFinishedMoveOf(moves) }
}

/** Oldest-first delta chain; forks and gaps fail closed. */
export function listWslMoveCutoverChain(
  userDataPath: string,
  journalKey: string
): WslMoveCutover[] {
  return scanWslMoveCutoverChain(userDataPath, journalKey).map((cutover) =>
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
  if (!existing && parsed.released !== undefined) {
    throw new Error('wsl_move_ledger_changed')
  }
  if (!existing) {
    // New moves only: a record already on disk must stay resumable whatever its size.
    assertWslMoveManifestFits(parsed.manifest)
  }
  if (existing) {
    assertWslMoveUpdate(existing, parsed, head)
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

/** Only the chain head advances; preserve its binding. */
function assertWslMoveUpdate(
  existing: WslMoveCutover,
  next: WslMoveCutover,
  head: WslMoveCutover | undefined
): void {
  if (
    next.manifestSha256 !== existing.manifestSha256 ||
    next.supersedesMigrationId !== existing.supersedesMigrationId ||
    // Recovery maps the moved paths with these, so they never change after `prepared`.
    JSON.stringify(next.mappedDrives) !== JSON.stringify(existing.mappedDrives) ||
    JSON.stringify(next.driveFolders) !== JSON.stringify(existing.driveFolders) ||
    JSON.stringify(next.unmovedWorktreePaths) !== JSON.stringify(existing.unmovedWorktreePaths)
  ) {
    throw new Error('wsl_move_binding_changed')
  }
  const order = (phase: WslMoveCutover['phase']): number => WSL_MOVE_CUTOVER_PHASES.indexOf(phase)
  if (order(next.phase) < order(existing.phase)) {
    throw new Error('wsl_move_phase_regressed')
  }
  if (order(next.phase) > order(existing.phase) + 1) {
    throw new Error('wsl_move_phase_skipped')
  }
  if (head && head.migrationId !== existing.migrationId && next.phase !== existing.phase) {
    throw new Error('wsl_move_superseded')
  }
  assertWslMoveLedgerUpdate(existing, next)
  assertWslMoveRestoreHintsUpdate(existing, next)
  assertWslMoveAutomationsUpdate(existing, next)
  assertWslMoveReleasedUpdate(existing, next)
}

/** Released projects only grow, and only on a finished move, so a stale writer never re-fences one. */
function assertWslMoveReleasedUpdate(existing: WslMoveCutover, next: WslMoveCutover): void {
  const ids = (cutover: WslMoveCutover): string[] => [
    ...(cutover.released?.repoIds ?? []).map((id) => `repo:${id}`),
    ...(cutover.released?.folderWorkspaceIds ?? []).map((id) => `folder:${id}`)
  ]
  const before = ids(existing)
  const after = new Set(ids(next))
  if (
    !before.every((id) => after.has(id)) ||
    (after.size > before.length && !isWslMoveCutoverFinished(next))
  ) {
    throw new Error('wsl_move_ledger_changed')
  }
}

/** Written once, with the `quiesced` record that captured them, and never changed after. */
/** Part of the move's binding: written with the record and never changed. */
function assertWslMoveAutomationsUpdate(existing: WslMoveCutover, next: WslMoveCutover): void {
  if (
    JSON.stringify(existing.automationsToReenable) !== JSON.stringify(next.automationsToReenable)
  ) {
    throw new Error('wsl_move_binding_changed')
  }
}

function assertWslMoveRestoreHintsUpdate(existing: WslMoveCutover, next: WslMoveCutover): void {
  const before = existing.terminalRestoreHints
  const after = next.terminalRestoreHints
  if (before === undefined && after === undefined) {
    return
  }
  if (before !== undefined) {
    if (JSON.stringify(before) !== JSON.stringify(after)) {
      throw new Error('wsl_move_restore_hints_changed')
    }
    return
  }
  if (existing.phase !== 'source-fenced' || next.phase !== 'quiesced') {
    throw new Error('wsl_move_restore_hints_changed')
  }
}

/**
 * The rewrite ledger, and the seeded host workspaces beside it, only grow, and only while the
 * desktop rewrites (`destination-committed`):
 * append-only and without duplicates, so a stale writer cannot drop another's entry. Leaving that
 * phase needs a complete registry and every registered store recorded.
 */
function assertWslMoveLedgerUpdate(existing: WslMoveCutover, next: WslMoveCutover): void {
  const before = existing.rewrittenStores
  const after = next.rewrittenStores
  const kept = before.every((id, index) => after[index] === id)
  if (!kept || new Set(after).size !== after.length) {
    throw new Error('wsl_move_ledger_changed')
  }
  if (
    after.length > before.length &&
    (existing.phase !== 'destination-committed' || next.phase !== 'destination-committed')
  ) {
    throw new Error('wsl_move_ledger_changed')
  }
  const seededBefore = existing.seededHostWorkspaceIds ?? []
  const seededAfter = new Set(next.seededHostWorkspaceIds ?? [])
  if (
    !seededBefore.every((id) => seededAfter.has(id)) ||
    (seededAfter.size > seededBefore.length &&
      (existing.phase !== 'destination-committed' || next.phase !== 'destination-committed'))
  ) {
    throw new Error('wsl_move_ledger_changed')
  }
  const reenabledBefore = existing.reenabledAutomationIds ?? []
  const reenabledAfter = new Set(next.reenabledAutomationIds ?? [])
  if (
    !reenabledBefore.every((id) => reenabledAfter.has(id)) ||
    (reenabledAfter.size > reenabledBefore.length &&
      (existing.phase !== 'destination-committed' || next.phase !== 'destination-committed'))
  ) {
    throw new Error('wsl_move_ledger_changed')
  }
  if (
    existing.phase === 'destination-committed' &&
    next.phase === 'client-rewritten' &&
    (!isWslMoveDesktopRewriteRegistryComplete() ||
      pendingWslMoveDesktopRewriteStores(after).length > 0)
  ) {
    throw new Error('wsl_move_rewrite_incomplete')
  }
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
