import type { FileExplorerTreeRefreshOutcome } from '@/lib/files/explorer/file-explorer-types'

export type FileExplorerFullRefreshSettlement = FileExplorerTreeRefreshOutcome | 'dropped'

/** Outlives watch effects; `generation` orders debt records, debt refresh requests and wave starts. */
export type FileExplorerCoverageDebtLedger = {
  debt: { watchKey: string; loadSession: number; generation: number } | null
  generation: number
}

export function createFileExplorerCoverageDebtLedger(): FileExplorerCoverageDebtLedger {
  return { debt: null, generation: 0 }
}

export type FileExplorerCoverageDebtController = {
  record: () => void
  has: () => boolean
  /** True when the caller must request a full refresh. */
  consume: (owned: boolean) => boolean
  /** Taken when a full wave starts; that wave covers only debt and requests older than it. */
  waveToken: () => number
  /** Once per settled full wave; true when the caller must request one retry. */
  settle: (
    outcome: FileExplorerFullRefreshSettlement,
    session: number,
    admissible: boolean,
    waveToken: number
  ) => boolean
  dispose: () => void
}

/** Created per watch effect, so the in-flight guard and retry budget never outlive their scheduler. */
export function createFileExplorerCoverageDebtController({
  ledger,
  watchKey,
  getLoadSession,
  hasUnverifiedRestore
}: {
  ledger: FileExplorerCoverageDebtLedger
  watchKey: string
  getLoadSession: () => number
  hasUnverifiedRestore: () => boolean
}): FileExplorerCoverageDebtController {
  // A request belongs to the load session it was made in; another session's wave cannot settle it.
  let requested: { session: number; generation: number } | null = null
  let retryBudget = 0
  const currentDebt = (): FileExplorerCoverageDebtLedger['debt'] => {
    if (ledger.debt && ledger.debt.loadSession !== getLoadSession()) {
      ledger.debt = null
    }
    return ledger.debt?.watchKey === watchKey ? ledger.debt : null
  }
  const owed = (): boolean => currentDebt() !== null || hasUnverifiedRestore()
  const nextGeneration = (): number => ++ledger.generation
  const request = (): void => {
    requested = { session: getLoadSession(), generation: nextGeneration() }
  }

  return {
    record: () => {
      ledger.debt = { watchKey, loadSession: getLoadSession(), generation: nextGeneration() }
    },
    has: owed,
    consume: (owned) => {
      // An older session's request can never verify this session, so it must not block one.
      if (requested && requested.session !== getLoadSession()) {
        requested = null
      }
      if (requested || !owned || !owed()) {
        return false
      }
      request()
      retryBudget = 1
      return true
    },
    waveToken: () => ledger.generation,
    settle: (outcome, session, admissible, waveToken) => {
      const settling = requested
      // A wave from another session, or one started before the request, cannot settle it.
      if (settling && (session !== settling.session || waveToken < settling.generation)) {
        return false
      }
      requested = null
      if (!admissible) {
        return false
      }
      // Debt recorded while this wave ran (its consume was refused as in flight) is newer than it.
      const missedNewerDebt = (): boolean => {
        const debt = currentDebt()
        return !!debt && debt.loadSession === session && debt.generation > waveToken
      }
      if (outcome === 'refreshed') {
        retryBudget = 0
        const debt = currentDebt()
        if (debt && debt.loadSession === session && waveToken >= debt.generation) {
          ledger.debt = null
        }
      }
      // 'root-unreadable' and 'dropped' never retry: an unreadable root costs a dead timeout per try.
      if (settling && outcome === 'superseded' && retryBudget > 0 && owed()) {
        retryBudget--
        request()
        return true
      }
      if (
        settling &&
        (outcome === 'refreshed' || outcome === 'superseded' || outcome === 'partial') &&
        missedNewerDebt()
      ) {
        request()
        retryBudget = 1
        return true
      }
      return false
    },
    dispose: () => {
      requested = null
    }
  }
}
