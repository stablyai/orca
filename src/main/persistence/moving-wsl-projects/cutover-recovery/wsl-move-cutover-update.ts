import {
  WSL_MOVE_CUTOVER_PHASES,
  type WslMoveCutover
} from '../../../../shared/wsl-move/wsl-move-cutover'
import {
  isWslMoveDesktopRewriteRegistryComplete,
  pendingWslMoveDesktopRewriteStores
} from '../desktop-state/wsl-move-desktop-rewrite-stores'

/** Only the chain head advances; preserve its binding. */
export function assertWslMoveUpdate(
  existing: WslMoveCutover,
  next: WslMoveCutover,
  head: WslMoveCutover | undefined
): void {
  if (
    next.manifestSha256 !== existing.manifestSha256 ||
    next.supersedesMigrationId !== existing.supersedesMigrationId ||
    // Recovery maps the moved paths with these, so they never change after `prepared`.
    JSON.stringify(next.mappedDrives) !== JSON.stringify(existing.mappedDrives)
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
}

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
