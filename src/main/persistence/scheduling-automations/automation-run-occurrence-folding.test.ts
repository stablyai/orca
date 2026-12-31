import { describe, expect, it, vi } from 'vitest'
import type {
  AutomationRun,
  AutomationRunStatus
} from '../../../shared/automations/history/automation-run'
import type { AutomationRunEvent } from '../../../shared/automation-event-triggers'
import type { PersistedState } from '../../../shared/orca-profiles/persisted-state-types'
import { foldAutomationEvent } from './automation-run-occurrence-folding'
import type { AutomationRunOperations } from './automation-run-operations'

function alert(number: number, place: string, at: number): AutomationRunEvent {
  return {
    triggerId: 'on-1',
    source: 'github',
    event: 'security_alert',
    key: `alert:dependabot:1:${number}:created`,
    occurredAt: at,
    place
  }
}

function runFor(
  event: AutomationRunEvent,
  status: AutomationRunStatus = 'dispatched'
): AutomationRun {
  return {
    id: `run-${event.key}`,
    automationId: 'auto-1',
    title: 'alert',
    scheduledFor: event.occurredAt,
    status,
    trigger: 'event',
    event
  } as AutomationRun
}

function operationsWith(runs: AutomationRun[]): AutomationRunOperations {
  return {
    state: { automations: [], automationRuns: runs } as unknown as PersistedState,
    flush: vi.fn(),
    recordManualRun: vi.fn(),
    getWorkspaceDisplayName: () => null
  }
}

describe('foldAutomationEvent for security alerts', () => {
  it('folds a second alert on the same repo into the unfinished run', () => {
    const first = alert(1, 'acme/api', 1000)
    const ops = operationsWith([runFor(first)])

    const folded = foldAutomationEvent(ops, 'auto-1', alert(2, 'acme/api', 1500))

    expect(folded?.id).toBe(`run-${first.key}`)
    expect(folded?.occurrenceCount).toBe(2)
    expect(folded?.event?.key).toBe('alert:dependabot:1:2:created')
    expect(folded?.eventKeys).toEqual([first.key])
  })

  it('starts a separate run for another repo or once the earlier run has finished', () => {
    const first = alert(1, 'acme/api', 1000)
    const ops = operationsWith([runFor(first)])
    expect(foldAutomationEvent(ops, 'auto-1', alert(2, 'acme/web', 1500))).toBeNull()

    const finished = operationsWith([runFor(first, 'completed')])
    expect(foldAutomationEvent(finished, 'auto-1', alert(2, 'acme/api', 1500))).toBeNull()
  })
})
