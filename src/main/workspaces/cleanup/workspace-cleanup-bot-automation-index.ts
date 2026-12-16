// Pass-scoped, event-invalidated automation and run-history index for workspace cleanup.
import type { Automation } from '../../../shared/automations/automation-definition'
import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'

export type BotAutomationRunLookup =
  | { status: 'ok'; run: AutomationRun | undefined }
  | { status: 'unverified' }

export type BotAutomationIndex = {
  /** 'unverified' if automation definitions failed to load cleanly; callers fail closed on provenance/deletion. */
  status: 'ok' | 'unverified'
  automationsById: ReadonlyMap<string, Automation>
  getRun: (runId: string) => AutomationRun | undefined
  /** Distinguishes a cleanly-loaded absent run (pruned/deleted) from unreadable or unwired run storage. */
  readRun: (runId: string) => BotAutomationRunLookup
  recurringTargetWorktreeIds: ReadonlySet<string>
  recurringBotTargetWorktreeIds?: ReadonlySet<string>
}

export type PassBotAutomationIndex = {
  read: () => BotAutomationIndex
  dispose: () => void
}

/** Builds O(1) lookup maps for automations once per cleanup pass; run history loads lazily on first lookup. */
export function buildBotAutomationIndex(store: RuntimeStore): BotAutomationIndex {
  const automationsById = new Map<string, Automation>()
  const recurringTargetWorktreeIds = new Set<string>()
  const recurringBotTargetWorktreeIds = new Set<string>()
  let status: 'ok' | 'unverified' = store.isAutomationStorageUnverified?.() ? 'unverified' : 'ok'
  if (typeof store.listAutomations === 'function') {
    try {
      const automations = store.listAutomations()
      if (!Array.isArray(automations)) {
        status = 'unverified'
      } else {
        for (const automation of automations) {
          automationsById.set(automation.id, automation)
          if (
            automation.enabled &&
            automation.workspaceMode === 'existing' &&
            automation.workspaceId
          ) {
            recurringTargetWorktreeIds.add(automation.workspaceId)
            if (automation.bot) {
              recurringBotTargetWorktreeIds.add(automation.workspaceId)
            }
          }
        }
      }
    } catch {
      status = 'unverified'
    }
  }
  let runsById: Map<string, AutomationRun> | null = null
  const loadRunsOrThrow = (): Map<string, AutomationRun> | null => {
    if (runsById !== null) {
      return runsById
    }
    if (typeof store.listAutomationRuns !== 'function') {
      return null
    }
    const runs = store.listAutomationRuns()
    if (!Array.isArray(runs)) {
      throw new Error('automation runs storage returned non-array')
    }
    const loaded = new Map<string, AutomationRun>()
    for (const run of runs) {
      loaded.set(run.id, run)
    }
    runsById = loaded
    return runsById
  }
  return {
    status,
    automationsById,
    getRun: (runId) => loadRunsOrThrow()?.get(runId),
    readRun: (runId) => {
      if (store.isAutomationStorageUnverified?.()) {
        return { status: 'unverified' }
      }
      try {
        const loaded = loadRunsOrThrow()
        return loaded ? { status: 'ok', run: loaded.get(runId) } : { status: 'unverified' }
      } catch {
        return { status: 'unverified' }
      }
    },
    recurringTargetWorktreeIds,
    recurringBotTargetWorktreeIds
  }
}

/**
 * Reuses one `BotAutomationIndex` across a cleanup pass (initial scan, post-backfill refresh, and
 * every pre-removal recheck), invalidating immediately if an automation or run changes mid-pass.
 */
export function createPassBotAutomationIndex(
  store: RuntimeStore,
  runtime?: Pick<OrcaRuntimeService, 'onClientEvent'>
): PassBotAutomationIndex {
  let cached: BotAutomationIndex | null = null
  const unsubscribe =
    typeof runtime?.onClientEvent === 'function'
      ? runtime.onClientEvent(
          (event) => {
            if (event.type === 'automationsChanged') {
              cached = null
            }
          },
          { consumesTerminalSideEffects: false }
        )
      : null
  return {
    read: () => {
      cached ??= buildBotAutomationIndex(store)
      return cached
    },
    dispose: () => {
      unsubscribe?.()
      cached = null
    }
  }
}
