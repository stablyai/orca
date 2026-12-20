import { describe, expect, it } from 'vitest'
import type { Automation } from '../../shared/automations/automation-definition'
import type { AutomationRun } from '../../shared/automations/history/automation-run'
import type { AutomationRunEvent } from '../../shared/automation-event-triggers'
import {
  runForEvent,
  takingAutomation,
  type AutomationTriggerRunContext
} from './automation-trigger-runs'

function onceWait(): Automation {
  return {
    id: 'wait-1',
    name: 'Wait for message',
    prompt: 'Follow up',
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
    rrule: '',
    dtstart: 1_000,
    timezone: 'UTC',
    timezoneExplicit: true,
    enabled: true,
    nextRunAt: 100_000,
    missedRunPolicy: 'run_once_within_grace',
    missedRunGraceMinutes: 720,
    createdAt: 1_000,
    updatedAt: 1_000,
    on: [{ id: 'trig-1', source: 'slack', event: 'message' }],
    once: { by: 100_000 }
  }
}

function makeEvent(key: string, occurredAt = 2_000): AutomationRunEvent {
  return {
    triggerId: 'trig-1',
    source: 'slack',
    event: 'message',
    key,
    occurredAt
  }
}

function makeRun(overrides: Partial<AutomationRun>): AutomationRun {
  return {
    id: 'run-existing',
    automationId: 'wait-1',
    title: 'Wait run',
    scheduledFor: 2_000,
    status: 'completed',
    trigger: 'scheduled',
    workspaceId: 'r1::wt1',
    sessionKind: 'chat',
    chatSessionId: 'chat-1',
    terminalSessionId: null,
    terminalPaneKey: null,
    terminalPtyId: null,
    outputSnapshot: null,
    precheckResult: null,
    usage: null,
    error: null,
    startedAt: 2_000,
    dispatchedAt: 2_000,
    createdAt: 2_000,
    ...overrides
  }
}

function makeContext(initialRuns: AutomationRun[]) {
  const automation = onceWait()
  const runs = [...initialRuns]
  const store = {
    listAutomations: () => [automation],
    listAutomationRuns: (id?: string) =>
      id ? runs.filter((run) => run.automationId === id) : runs,
    getLatestAutomationOccurrence: () => null,
    getAutomationScheduleSpreadMs: () => 0
  }
  const ctx: AutomationTriggerRunContext = {
    store,
    wakeGateDelayMs: 0,
    inLane: async (_automationId, op) => await op(),
    describeRefusal: async () => null,
    resolveTarget: () => ({ ok: false, error: 'unused' }),
    dispatch: async () => {
      throw new Error('unexpected dispatch')
    },
    launch: () => {},
    once: null,
    runs: {
      createRun: async (_auto, scheduledFor, trigger = 'scheduled', event) => {
        const created = makeRun({
          id: `run-${runs.length + 1}`,
          scheduledFor,
          trigger,
          status: 'pending',
          ...(event ? { event } : {})
        })
        runs.push(created)
        return created
      },
      updateRun: async (result) => {
        const index = runs.findIndex((run) => run.id === result.runId)
        const updated: AutomationRun = {
          ...runs[index]!,
          status: result.status,
          ...(result.handledInTurn ? { handledInTurn: true as const } : {})
        }
        runs[index] = updated
        return updated
      },
      commitRun: async () => {
        throw new Error('unexpected commitRun')
      },
      repeatSkip: async () => null,
      foldEvent: async () => null,
      advanceNextRun: async () => automation
    }
  }
  return { automation, runs, store, ctx }
}

describe('once-wait claim guard on takingAutomation and in-turn events', () => {
  it('rejects a second event when the wait already has a claimed run', async () => {
    const { automation, runs, store, ctx } = makeContext([
      makeRun({ id: 'run-deadline', trigger: 'scheduled', status: 'dispatched' })
    ])
    const event = makeEvent('evt-2')

    expect(takingAutomation(store, automation.id, event)).toBeNull()
    expect(
      await runForEvent(ctx, automation.id, event, {
        inTurn: { worktreeId: 'wt-1', sessionId: 'chat-1' }
      })
    ).toBeNull()
    expect(runs).toHaveLength(1)
  })

  it('rejects a new event in-turn when the wait has a retryable pre-start failure', async () => {
    const { automation, runs, store, ctx } = makeContext([
      makeRun({
        id: 'run-retry',
        trigger: 'event',
        status: 'dispatch_failed',
        retryableStartFailure: true,
        event: makeEvent('evt-1')
      })
    ])
    const event = makeEvent('evt-2', 3_000)

    expect(takingAutomation(store, automation.id, event)).toBeNull()
    expect(
      await runForEvent(ctx, automation.id, event, {
        inTurn: { worktreeId: 'wt-1', sessionId: 'chat-1' }
      })
    ).toBeNull()
    expect(runs).toHaveLength(1)
  })

  it('accepts the first event in-turn after manual or skipped runs, then rejects a second event key', async () => {
    const { automation, runs, store, ctx } = makeContext([
      makeRun({ id: 'run-manual', trigger: 'manual', status: 'completed' }),
      makeRun({ id: 'run-skip', trigger: 'scheduled', status: 'skipped_unavailable' })
    ])
    const first = makeEvent('evt-1', 2_000)
    const second = makeEvent('evt-2', 3_000)

    expect(takingAutomation(store, automation.id, first)).not.toBeNull()
    const recorded = await runForEvent(ctx, automation.id, first, {
      inTurn: { worktreeId: 'wt-1', sessionId: 'chat-1' }
    })
    expect(recorded).toMatchObject({ status: 'completed', handledInTurn: true })
    expect(runs).toHaveLength(3)

    expect(takingAutomation(store, automation.id, second)).toBeNull()
    expect(
      await runForEvent(ctx, automation.id, second, {
        inTurn: { worktreeId: 'wt-1', sessionId: 'chat-1' }
      })
    ).toBeNull()
    expect(runs).toHaveLength(3)
  })
})
