import { expect, it } from 'vitest'
import type { Automation } from '../../../shared/automations/automation-definition'
import { getDefaultPersistedState } from '../../../shared/orca-profiles/constants'
import {
  createAutomationRun,
  updateAutomationRun,
  type AutomationRunOperations
} from './automation-run-operations'

const slot = Date.parse('2026-11-30T09:30:00Z')

const automation: Automation = {
  id: 'a1',
  name: 'Every half hour',
  prompt: 'Check',
  precheck: null,
  agentId: 'claude',
  projectId: 'r1',
  executionTargetType: 'local',
  executionTargetId: 'local',
  schedulerOwner: 'local_host_service',
  workspaceMode: 'existing',
  workspaceId: 'r1::wt1',
  baseBranch: null,
  reuseSession: false,
  rrule: '*/30 * * * *',
  dtstart: slot,
  timezone: 'UTC',
  timezoneExplicit: true,
  enabled: true,
  nextRunAt: slot,
  missedRunPolicy: 'run_once_within_grace',
  missedRunGraceMinutes: 720,
  createdAt: slot,
  updatedAt: slot
}

function runOperations(): AutomationRunOperations {
  return {
    state: getDefaultPersistedState('/home/test'),
    flush: () => {},
    recordManualRun: () => {},
    getWorkspaceDisplayName: () => null
  }
}

it('retries a skipped one-time precheck at the same deadline and deduplicates the pending retry', () => {
  const operations = runOperations()
  const wait = {
    ...automation,
    createdAt: slot - 60_000,
    once: { by: slot },
    precheck: { command: 'check', timeoutSeconds: 5 }
  }
  const first = createAutomationRun(operations, wait, slot)
  updateAutomationRun(operations, { runId: first.id, status: 'skipped_precheck' })

  const retry = createAutomationRun(operations, wait, slot)
  expect(retry).toMatchObject({ status: 'pending', runNumber: 2 })
  expect(createAutomationRun(operations, wait, slot).id).toBe(retry.id)
})

it('keeps a scheduled run distinct from a Run Now row at the same timestamp', () => {
  const operations = runOperations()
  const manual = createAutomationRun(operations, automation, slot, 'manual')
  const scheduled = createAutomationRun(operations, automation, slot, 'scheduled')

  expect(scheduled.id).not.toBe(manual.id)
  expect(scheduled.trigger).toBe('scheduled')
  expect(createAutomationRun(operations, automation, slot, 'scheduled').id).toBe(scheduled.id)
})
