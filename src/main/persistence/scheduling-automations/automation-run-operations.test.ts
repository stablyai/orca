import { expect, it } from 'vitest'
import type { Automation } from '../../../shared/automations/automation-definition'
import type { AutomationRun } from '../../../shared/automations/history/automation-run'
import { getDefaultPersistedState } from '../../../shared/orca-profiles/constants'
import { updateAutomationRun, type AutomationRunOperations } from './automation-run-operations'
import { keptRunOutcome } from '../../automations/terminal-retention/runtime-run-session-state'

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

const makeLegacyRun = (overrides: Partial<AutomationRun> & { id: string }): AutomationRun => ({
  automationId: 'a-local',
  runContext: null,
  sourceContext: null,
  title: 'Run 1',
  scheduledFor: slot,
  status: 'completed',
  trigger: 'scheduled',
  workspaceId: 'r1::/repo',
  workspaceDisplayName: 'Original',
  sessionKind: 'terminal',
  chatSessionId: null,
  terminalSessionId: null,
  terminalPaneKey: null,
  terminalPtyId: null,
  outputSnapshot: null,
  precheckResult: null,
  usage: null,
  error: null,
  startedAt: slot,
  dispatchedAt: slot,
  createdAt: slot,
  ...overrides
})

it('keeps a failed run outcome and last run time across terminal retention writes, stale reads included', () => {
  const state = getDefaultPersistedState('/home/test')
  const failed = makeLegacyRun({
    id: 'run-failed',
    automationId: automation.id,
    status: 'dispatch_failed',
    error: 'Provider rejected the request',
    errorCode: 'providerRejected',
    providerDetail: 'quota exceeded',
    terminalPaneKey: 'tab-1:leaf-1',
    terminalPtyId: 'pty-1'
  })
  state.automations = [{ ...automation, lastRunAt: slot }]
  state.automationRuns = [failed]
  const operations: AutomationRunOperations = {
    state,
    flush: () => {},
    recordManualRun: () => {},
    getWorkspaceDisplayName: () => null
  }
  const snapshot = {
    format: 'plain_text' as const,
    content: '$ ',
    capturedAt: slot,
    truncated: false
  }

  updateAutomationRun(operations, { ...keptRunOutcome(failed), outputSnapshot: snapshot })
  // Retention read the run before its result was recorded.
  const readWhileDispatched = { ...failed, status: 'dispatched' as const, error: null }
  const closed = updateAutomationRun(operations, {
    ...keptRunOutcome(readWhileDispatched),
    terminalPaneKey: null,
    terminalPtyId: null,
    session: { phase: 'closed', since: slot + 1, closedReason: 'idle' }
  })

  expect(closed).toMatchObject({
    status: 'dispatch_failed',
    error: 'Provider rejected the request',
    errorCode: 'providerRejected',
    providerDetail: 'quota exceeded',
    outputSnapshot: snapshot,
    session: { phase: 'closed', closedReason: 'idle' }
  })
  expect(state.automations[0]!.lastRunAt).toBe(slot)
})
