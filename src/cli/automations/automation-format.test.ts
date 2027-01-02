import { describe, expect, it } from 'vitest'
import type { Automation } from '#shared/automations/automation-definition'
import type { AutomationRun } from '#shared/automations/history/automation-run'
import { formatAutomationShow } from './automation-format'
import { formatAutomationRuns } from './automation-runs-format'

const OCCURRENCE = Date.UTC(2026, 0, 1, 9, 0)

function automation(overrides: Partial<Automation> = {}): Automation {
  return {
    id: 'automation-1',
    name: 'Morning review',
    prompt: 'Review open changes',
    precheck: null,
    agentId: 'codex',
    projectId: 'repo-1',
    executionTargetType: 'local',
    executionTargetId: 'local',
    schedulerOwner: 'local_host_service',
    workspaceMode: 'new_per_run',
    workspaceId: null,
    baseBranch: null,
    reuseSession: false,
    timezone: 'UTC',
    rrule: 'FREQ=DAILY;BYHOUR=9;BYMINUTE=0',
    dtstart: OCCURRENCE,
    enabled: true,
    nextRunAt: OCCURRENCE,
    missedRunPolicy: 'run_once_within_grace',
    missedRunGraceMinutes: 60,
    createdAt: OCCURRENCE - 60_000,
    updatedAt: OCCURRENCE - 60_000,
    ...overrides
  }
}

function run(overrides: Partial<AutomationRun> = {}): AutomationRun {
  return {
    id: 'run-1',
    automationId: 'automation-1',
    title: 'Morning review run 1',
    scheduledFor: OCCURRENCE,
    status: 'completed',
    trigger: 'scheduled',
    workspaceId: 'workspace-1',
    sessionKind: 'terminal',
    chatSessionId: null,
    terminalSessionId: null,
    terminalPaneKey: null,
    terminalPtyId: null,
    outputSnapshot: null,
    precheckResult: null,
    usage: null,
    error: null,
    startedAt: OCCURRENCE,
    dispatchedAt: OCCURRENCE,
    createdAt: OCCURRENCE,
    ...overrides
  }
}

describe('automation schedule visibility', () => {
  it('labels a due schedule inside and past the normal start window', () => {
    const within = formatAutomationShow(
      { automation: automation({ nextRunAt: OCCURRENCE }) },
      OCCURRENCE + 4 * 60_000
    )
    expect(within).toContain(`nextRunAt: ${new Date(OCCURRENCE).toISOString()}`)
    expect(within).toContain('startWindow: within normal start window (up to 4m)')

    const past = formatAutomationShow(
      { automation: automation({ nextRunAt: OCCURRENCE }) },
      OCCURRENCE + 4 * 60_000 + 1
    )
    expect(past).toContain('startWindow: past normal start window')
  })

  it('does not evaluate disabled or future schedules', () => {
    const disabled = formatAutomationShow(
      { automation: automation({ enabled: false, nextRunAt: OCCURRENCE }) },
      OCCURRENCE + 60_000
    )
    expect(disabled).toContain('startWindow: not evaluated (automation disabled)')

    const future = formatAutomationShow(
      { automation: automation({ nextRunAt: OCCURRENCE }) },
      OCCURRENCE - 1
    )
    expect(future).not.toContain('startWindow:')
  })

  it('does not evaluate a due schedule while its bot is paused', () => {
    const paused = formatAutomationShow(
      {
        automation: automation({ nextRunAt: OCCURRENCE }),
        pausedBotAutomationIds: ['automation-1']
      },
      OCCURRENCE + 60_000
    )

    expect(paused).toContain('startWindow: not evaluated (bot paused)')
  })

  it('shows start lag only for scheduled runs that actually started', () => {
    const output = formatAutomationRuns({
      runs: [
        run({ id: 'scheduled', startedAt: OCCURRENCE + 234_000 }),
        run({
          id: 'precheck',
          status: 'skipped_precheck',
          startedAt: OCCURRENCE + 61_000
        }),
        run({ id: 'manual', trigger: 'manual', startedAt: OCCURRENCE + 90_000 }),
        run({ id: 'missed', status: 'skipped_missed', startedAt: OCCURRENCE + 120_000 }),
        run({ id: 'unavailable', status: 'skipped_unavailable', startedAt: OCCURRENCE + 45_000 }),
        run({ id: 'pending', status: 'pending', startedAt: null })
      ]
    })

    expect(output).toContain('startLag: 3m 54s after scheduled time')
    expect(output).toContain('startLag: 1m 1s after scheduled time')
    expect(output.match(/startLag:/g)).toHaveLength(2)
  })

  it('omits start lag when dispatch failed before a precheck or agent launch', () => {
    const failed = formatAutomationRuns({
      runs: [
        run({ id: 'never-started', status: 'dispatch_failed', startedAt: OCCURRENCE + 60_000 })
      ]
    })
    const prechecked = formatAutomationRuns({
      runs: [
        run({
          id: 'prechecked',
          status: 'dispatch_failed',
          startedAt: OCCURRENCE + 30_000,
          precheckResult: {
            command: 'true',
            exitCode: 0,
            timedOut: false,
            durationMs: 10,
            stdout: '',
            stderr: '',
            stdoutTruncated: false,
            stderrTruncated: false,
            error: null,
            startedAt: OCCURRENCE + 1_000,
            completedAt: OCCURRENCE + 1_010
          }
        })
      ]
    })

    expect(failed).not.toContain('startLag:')
    expect(prechecked).toContain('startLag: 30s after scheduled time')
  })

  it('keeps start lag for a run refused only after its precheck ran', () => {
    const output = formatAutomationRuns({
      runs: [
        run({
          id: 'refused-after-precheck',
          status: 'skipped_unavailable',
          startedAt: OCCURRENCE + 20_000,
          precheckResult: {
            command: 'true',
            exitCode: 0,
            timedOut: false,
            durationMs: 10,
            stdout: '',
            stderr: '',
            stdoutTruncated: false,
            stderrTruncated: false,
            error: null,
            startedAt: OCCURRENCE + 1_000,
            completedAt: OCCURRENCE + 1_010
          }
        })
      ]
    })

    expect(output).toContain('startLag: 20s after scheduled time')
  })
})
