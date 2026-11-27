import type { FileExplorerTreeRefreshOutcome } from '../tree/file-explorer-types'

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
  let requestedGeneration: number | null = null
  let retryBudget = 0
  const currentDebt = (): FileExplorerCoverageDebtLedger['debt'] => {
    if (ledger.debt && ledger.debt.loadSession !== getLoadSession()) {
      ledger.debt = null
    }
    return ledger.debt?.watchKey === watchKey ? ledger.debt : null
  }
  const owed = (): boolean => currentDebt() !== null || hasUnverifiedRestore()
  const nextGeneration = (): number => ++ledger.generation

  return {
    record: () => {
      ledger.debt = { watchKey, loadSession: getLoadSession(), generation: nextGeneration() }
    },
    has: owed,
    consume: (owned) => {
      if (requestedGeneration !== null || !owned || !owed()) {
        return false
      }
      requestedGeneration = nextGeneration()
      retryBudget = 1
      return true
    },
    waveToken: () => ledger.generation,
    settle: (outcome, session, admissible, waveToken) => {
      const requested = requestedGeneration
      // A wave that started before the debt refresh was asked for cannot settle that request.
      if (requested !== null && waveToken < requested) {
        return false
      }
      requestedGeneration = null
      if (!admissible) {
        return false
      }
      if (outcome === 'refreshed') {
        retryBudget = 0
        const debt = currentDebt()
        if (debt && debt.loadSession === session && waveToken >= debt.generation) {
          ledger.debt = null
        }
        return false
      }
      // 'root-unreadable' and 'dropped' never retry: an unreadable root costs a dead timeout per try.
      if (requested !== null && outcome === 'superseded' && retryBudget > 0 && owed()) {
        retryBudget--
        requestedGeneration = nextGeneration()
        return true
      }
      return false
    },
    dispose: () => {
      requestedGeneration = null
    }
  }
}
