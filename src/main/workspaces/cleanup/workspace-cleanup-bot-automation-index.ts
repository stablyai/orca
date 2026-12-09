// Pass-scoped, event-invalidated automation and run-history index for workspace cleanup.
import type { Automation } from '../../../shared/automations/automation-definition'
import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'

export type BotAutomationIndex = {
  automationsById: ReadonlyMap<string, Automation>
  getRun: (runId: string) => AutomationRun | undefined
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
  for (const automation of store.listAutomations?.() ?? []) {
    automationsById.set(automation.id, automation)
    if (automation.enabled && automation.workspaceMode === 'existing' && automation.workspaceId) {
      recurringTargetWorktreeIds.add(automation.workspaceId)
      if (automation.bot) {
        recurringBotTargetWorktreeIds.add(automation.workspaceId)
      }
    }
  }
  let runsById: Map<string, AutomationRun> | null = null
  return {
    automationsById,
    getRun: (runId) => {
      if (!runsById) {
        const loaded = new Map<string, AutomationRun>()
        for (const run of store.listAutomationRuns?.() ?? []) {
          loaded.set(run.id, run)
        }
        runsById = loaded
      }
      return runsById.get(runId)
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
