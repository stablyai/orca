import type {
  AutomationRun,
  ReadonlyAutomationRun
} from '../../../shared/automations/history/automation-run'
import {
  compareAutomationRunsNewestFirst,
  paginateAutomationRuns
} from '../../../shared/automations/history/automation-run-cursor'
import type { PersistedState } from '../../../shared/orca-profiles/persisted-state-types'
import { normalizeAutomationPrecheckResult } from './automation-context-migration'

const runsByAutomationCache = new WeakMap<readonly AutomationRun[], Map<string, AutomationRun[]>>()

function indexRunsByAutomation(runs: readonly AutomationRun[]): Map<string, AutomationRun[]> {
  let indexed = runsByAutomationCache.get(runs)
  if (!indexed) {
    indexed = Map.groupBy(runs, (run) => run.automationId)
    runsByAutomationCache.set(runs, indexed)
  }
  return indexed
}

function normalizedNewestFirst(runs: readonly AutomationRun[]): readonly ReadonlyAutomationRun[] {
  return runs
    .map((run) => ({
      ...run,
      precheckResult: normalizeAutomationPrecheckResult(run.precheckResult)
    }))
    .sort(compareAutomationRunsNewestFirst)
}

export function listAutomationRuns(state: PersistedState, automationId?: string) {
  const runs = state.automationRuns ?? []
  return normalizedNewestFirst(
    automationId ? (indexRunsByAutomation(runs).get(automationId) ?? []) : runs
  )
}

/** Each named automation's runs, newest first, backed by a WeakMap index per immutable run array. */
export function listAutomationRunsByAutomation(
  state: PersistedState,
  automationIds: readonly string[]
) {
  const result = new Map<string, readonly ReadonlyAutomationRun[]>()
  if (automationIds.length === 0) {
    return result
  }
  const indexed = indexRunsByAutomation(state.automationRuns ?? [])
  for (const id of new Set(automationIds)) {
    const runs = indexed.get(id)
    if (runs?.length) {
      result.set(id, normalizedNewestFirst(runs))
    }
  }
  return result
}

export function listAutomationRunsPage(
  state: PersistedState,
  automationId: string | undefined,
  limit = 100,
  cursor?: string
) {
  return paginateAutomationRuns(listAutomationRuns(state, automationId), limit, cursor)
}
