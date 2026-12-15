import { describe, expect, it } from 'vitest'
import type { Automation } from '../../shared/automations/automation-definition'
import type { HarnessFlow } from '../../shared/harness/harness-flow-types'
import type { HarnessRun, HarnessRunStep } from '../../shared/harness/harness-run-types'
import { buildAutomationQueueStatus, harnessRunQueueSteps } from './automation-queue-status'

const WORKSPACE = 'r1::/repo/auto-tickets-1'
const NOW = Date.UTC(2026, 11, 1, 12)

const automation: Automation = {
  id: 'auto-1',
  name: 'Tickets',
  prompt: 'Take the next ticket',
  precheck: null,
  agentId: 'claude',
  projectId: 'r1',
  executionTargetType: 'local',
  executionTargetId: 'local',
  schedulerOwner: 'local_host_service',
  workspaceMode: 'new_per_run',
  workspaceId: null,
  baseBranch: null,
  reuseSession: false,
  timezone: 'UTC',
  rrule: 'FREQ=HOURLY',
  dtstart: 0,
  enabled: true,
  nextRunAt: NOW + 60_000,
  missedRunPolicy: 'run_once_within_grace',
  missedRunGraceMinutes: 30,
  maxParallelRuns: 2,
  createdAt: 0,
  updatedAt: 0
}

const base = { block: '', position: { x: 0, y: 0 } }
const stepFields = { inputs: [], outputKey: '', joinAll: false, maxVisits: 1, limitTarget: null }
const flow: HarnessFlow = {
  schemaVersion: 1,
  id: 'ticket',
  name: 'Ticket',
  description: '',
  scope: { kind: 'global' },
  basedOnFlowId: null,
  defaultAgent: 'claude',
  sharedInstructions: '',
  project: {
    appCommand: '',
    appUrl: '',
    testCommand: '',
    evidenceTool: '',
    notes: '',
    prMode: 'single'
  },
  nodes: [
    {
      ...base,
      id: 'start',
      kind: 'start',
      title: 'Start',
      fields: [{ key: 'ticket', label: 'Ticket', options: [], optional: false }]
    },
    { ...base, id: 'take', kind: 'human', title: 'Take', prompt: '', ...stepFields },
    { ...base, id: 'repro', kind: 'human', title: 'Reproduce', prompt: '', ...stepFields },
    { ...base, id: 'plan', kind: 'human', title: 'Plan', prompt: '', ...stepFields },
    { ...base, id: 'end', kind: 'end', title: 'End' }
  ],
  edges: [],
  updatedAt: 0
}

function step(nodeId: string, status: HarnessRunStep['status'], output = ''): HarnessRunStep {
  return {
    id: `step-${nodeId}`,
    nodeId,
    taskId: null,
    title: nodeId,
    visit: 1,
    status,
    agent: 'claude',
    session: null,
    output,
    outcome: null,
    error: null,
    startedAt: 10,
    endedAt: status === 'done' ? 20 : null
  }
}

function harnessRun(overrides: Partial<HarnessRun>): HarnessRun {
  return {
    id: 'flow-1',
    mode: 'chat',
    chatSessionId: null,
    chatTasks: [],
    flowId: 'ticket',
    flowName: 'Ticket',
    flow,
    worktreeId: WORKSPACE,
    status: 'running',
    vars: { ticket: 'OP-203' },
    steps: [step('take', 'done'), step('repro', 'running', 'one\ntwo\n\nthree\nfour')],
    pending: [],
    error: null,
    createdAt: NOW - 60_000,
    updatedAt: NOW,
    ...overrides
  }
}

describe('harnessRunQueueSteps', () => {
  it('lists work nodes with done, current and todo states', () => {
    expect(harnessRunQueueSteps(harnessRun({})).map((entry) => [entry.title, entry.state])).toEqual(
      [
        ['Take', 'done'],
        ['Reproduce', 'current'],
        ['Plan', 'todo']
      ]
    )
  })
})

describe('buildAutomationQueueStatus', () => {
  it('splits running and finished flows of the automation and names them by ticket', () => {
    const status = buildAutomationQueueStatus({
      automation,
      runs: [],
      worktreeMeta: {
        [WORKSPACE]: {
          displayName: 'auto-tickets-1',
          automationProvenance: {
            kind: 'created-by-automation',
            automationId: 'auto-1',
            automationNameSnapshot: 'Tickets',
            automationRunId: 'run-1',
            automationRunTitleSnapshot: 'Tickets',
            createdAt: 0,
            executionTargetType: 'local',
            executionTargetId: 'local',
            projectId: 'r1'
          },
          comment: '',
          linkedIssue: null,
          linkedPR: null,
          linkedLinearIssue: null,
          isArchived: false,
          isUnread: false,
          isPinned: false,
          sortOrder: 0,
          lastActivityAt: 0
        }
      },
      lineage: {},
      harnessRuns: [
        harnessRun({}),
        harnessRun({ id: 'flow-0', status: 'completed', vars: { ticket: 'OP-200' } }),
        harnessRun({ id: 'old', status: 'completed', updatedAt: NOW - 8 * 24 * 3600_000 }),
        harnessRun({ id: 'elsewhere', worktreeId: 'r1::/repo/manual' })
      ],
      repos: [{ id: 'r1', displayName: 'Panel' }],
      items: [{ id: 'i1', label: 'OP-46', source: 'resume', addedAt: 0 }],
      taken: [
        {
          id: 't1',
          label: 'OP-203',
          title: 'Medidas ocultas',
          source: 'todo',
          addedAt: 0,
          takenAt: NOW
        }
      ],
      now: NOW
    })

    expect(status).toMatchObject({
      maxParallelRuns: 2,
      activeCount: 1,
      items: [{ label: 'OP-46' }]
    })
    expect(status.running).toEqual([
      expect.objectContaining({
        id: 'flow-1',
        label: 'OP-203',
        title: 'Medidas ocultas',
        repoName: 'Panel',
        workspacePath: '/repo/auto-tickets-1',
        workspaceName: 'auto-tickets-1',
        activity: ['two', 'three', 'four']
      })
    ])
    expect(status.finished.map((entry) => entry.label)).toEqual(['OP-200'])
  })
})
