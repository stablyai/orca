// Host-side batch archiving for ended one-time waits: single batch write, strict preservation of
// pending waits, running jobs, and recurring schedules.
import type { Automation, OnceWaitArchiveReason } from '#shared/automations/automation-definition'
import type { ReadonlyAutomationRun } from '#shared/automations/history/automation-run'
import { classifyOnceWait, isEndedOnceWaitState } from '#shared/automations/once-wait-archive'
import type { AutomationBatchUpdateResult } from '../persistence/scheduling-automations/automation-definition-update'

export type OnceWaitArchiveBatchEntry = {
  id: string
  updates: {
    enabled: false
    archivedAt: number
    archivedReason: OnceWaitArchiveReason
  }
}

type ArchiveEndedOnceWaitsInput = {
  automations: readonly Automation[]
  listRunsByAutomation: (
    automationIds: readonly string[]
  ) => ReadonlyMap<string, readonly ReadonlyAutomationRun[]>
  updateMany: (
    entries: readonly OnceWaitArchiveBatchEntry[]
  ) => Promise<AutomationBatchUpdateResult[]>
  now?: number
  botId?: string
  automationIds?: readonly string[]
}

type ArchiveEndedOnceWaitsResult = {
  archivedIds: string[]
  archivedCount: number
  preservedCount: number
}

/** Archives all eligible ended one-time waits in scope with one batch write; idempotent on repeat calls. */
export async function archiveEndedOnceWaits(
  input: ArchiveEndedOnceWaitsInput
): Promise<ArchiveEndedOnceWaitsResult> {
  const now = input.now ?? Date.now()
  const requestedIds = input.automationIds ? new Set(input.automationIds) : null
  const scoped = input.automations.filter((automation) => {
    if (input.botId !== undefined && automation.bot?.botId !== input.botId) {
      return false
    }
    if (requestedIds !== null && !requestedIds.has(automation.id)) {
      return false
    }
    return true
  })

  if (scoped.length === 0) {
    return { archivedIds: [], archivedCount: 0, preservedCount: 0 }
  }

  const runsByAutomation = input.listRunsByAutomation(scoped.map((entry) => entry.id))
  const batch: OnceWaitArchiveBatchEntry[] = []
  let preservedCount = 0

  for (const automation of scoped) {
    const runs = runsByAutomation.get(automation.id) ?? []
    const state = classifyOnceWait(automation, runs, now)
    if (isEndedOnceWaitState(state)) {
      batch.push({
        id: automation.id,
        updates: {
          enabled: false,
          archivedAt: now,
          archivedReason: state
        }
      })
    } else if (state !== 'archived') {
      preservedCount += 1
    }
  }

  if (batch.length === 0) {
    return { archivedIds: [], archivedCount: 0, preservedCount }
  }

  const results = await input.updateMany(batch)
  const archivedIds: string[] = []
  for (const result of results) {
    if ('automation' in result) {
      archivedIds.push(result.id)
    }
  }
  return {
    archivedIds,
    archivedCount: archivedIds.length,
    preservedCount
  }
}
