import { expect, it } from 'vitest'
import { createAgentStatusStore } from '../../../shared/agent-status/store/agent-status-store'
import { createAgentChildWorkAdmission } from '../../../shared/agent-status/child-work/agent-status-child-work-admission'
import { reconcileAgentChildWorkEvidence } from '../../../shared/agent-status/child-work/agent-status-child-work-reconciliation'
import { projectAgentChildWorkViews } from '../../../shared/agent-status/child-work/agent-status-child-work-view'
import {
  agentChildWorkViewsEqual,
  decodeAgentChildWorkViews
} from '../../../shared/agent-status/child-work/agent-status-child-work-view-wire'
import { makeStructuredAgentStatusSubject } from '../../../shared/agent-status/contracts/agent-status-subject'
import { workflowRunView } from '../../../shared/agent-status/presentation/workflow-run-view'
import { ClaudeChildWorkDecoder } from './claude-child-work-decoder'

// Frames captured from CLI 2.1.354 through SDK 0.3.346, reduced to the fields under test.
function run() {
  const parent = makeStructuredAgentStatusSubject(
    { executionHostId: 'local', wslDistro: null, workspaceId: '/folder', workspaceKind: 'folder' },
    'session-1'
  )
  const store = createAgentStatusStore({ epoch: 'workflow', mode: 'authority' })
  store.applyMutation({ parent: { subject: parent } })
  const admission = createAgentChildWorkAdmission(store, { mintChildWorkId: () => 'child-1' })
  const decoder = new ClaudeChildWorkDecoder()
  let clock = 0
  return (subtype: string, fields: Record<string, unknown> = {}, toolUseId = 'spawn') => {
    decoder.observe({
      type: 'system',
      subtype,
      task_id: 'run-1',
      tool_use_id: toolUseId,
      ...fields
    })
    reconcileAgentChildWorkEvidence({
      store,
      admission,
      parent,
      provider: 'claude',
      evidence: decoder.drain((clock += 100))
    })
    const record = store.getChildren(parent)[0]
    const views = projectAgentChildWorkViews([record], store.getAliasesForChild('child-1'))
    return { record, views }
  }
}

const phases = [
  { type: 'workflow_phase', index: 1, title: 'Alpha' },
  { type: 'workflow_phase', index: 2, title: 'Beta' }
]

function agent(index: number, label: string, state: string, startedAt?: number, phaseIndex = 1) {
  return { type: 'workflow_agent', index, label, phaseIndex, state, startedAt }
}

function snapshot(...agents: ReturnType<typeof agent>[]) {
  return { workflow_progress: [...phases, ...agents] }
}

const toolCallsOnly = { workflow_agent_tool_calls: [{ index: 1, toolCalls: 0 }] }

function counts(views: ReturnType<ReturnType<typeof run>>['views']) {
  return views[0].workflow?.phases.map(({ done, failed, total }) => [done, failed, total])
}

it('carries a workflow run’s newest snapshot through the store and the wire', () => {
  const send = run()
  send('task_started', { task_type: 'local_workflow' })

  const first = send('task_progress', snapshot(agent(1, 'a1', 'start', 1), agent(2, 'a2', 'start')))
  expect(first.views[0].workflow).toEqual({
    phases: [
      { index: 1, title: 'Alpha', total: 2, done: 0, failed: 0, queued: 1 },
      { index: 2, title: 'Beta', total: 0, done: 0, failed: 0, queued: 0 }
    ],
    agents: [
      { index: 1, label: 'a1', phaseIndex: 1, state: 'running', startedAt: 1 },
      { index: 2, label: 'a2', phaseIndex: 1, state: 'queued' }
    ]
  })
  expect(send('task_progress', toolCallsOnly).views[0].workflow).toEqual(first.views[0].workflow)

  const second = send(
    'task_progress',
    snapshot(agent(1, 'a1', 'done', 1), agent(2, 'a2', 'start', 2))
  )
  expect(counts(second.views)).toEqual([
    [1, 0, 2],
    [0, 0, 0]
  ])
  const third = send(
    'task_progress',
    snapshot(agent(1, 'a1', 'done', 1), agent(2, 'a2', 'done', 2), agent(3, 'b1', 'start', 3, 2))
  )
  expect(counts(third.views)).toEqual([
    [2, 0, 2],
    [0, 0, 1]
  ])
  const last = send(
    'task_progress',
    snapshot(agent(1, 'a1', 'done', 1), agent(2, 'a2', 'done', 2), agent(3, 'b1', 'done', 3, 2))
  )
  expect(counts(last.views)).toEqual([
    [2, 0, 2],
    [1, 0, 1]
  ])

  const decoded = decodeAgentChildWorkViews(JSON.parse(JSON.stringify(last.views)))
  expect(agentChildWorkViewsEqual(decoded, last.views)).toBe(true)
  const changed = structuredClone(last.views)
  changed[0].workflow!.agents[2].state = 'failed'
  expect(agentChildWorkViewsEqual(changed, last.views)).toBe(false)

  const completed = send('task_notification', { status: 'completed' })
  expect(completed.views[0].workflow).toEqual(last.views[0].workflow)
  expect(
    send('task_started', { task_type: 'local_workflow' }, 'resume').views[0].workflow
  ).toBeUndefined()

  // The script threw: the CLI fails what was running and leaves the queued agent as it was.
  const fail = run()
  fail('task_started', { task_type: 'local_workflow' })
  fail(
    'task_progress',
    snapshot(
      agent(1, 'slow1', 'error', 1),
      agent(2, 'quick', 'done', 1),
      agent(3, 'slow2', 'error'),
      agent(4, 'slow3', 'start')
    )
  )
  const failed = fail('task_updated', { patch: { status: 'failed', error: 'script failure' } })
  expect(failed.record).toMatchObject({ membership: 'settled', outcome: 'failed' })
  expect(failed.views[0].workflow?.agents.map(({ state }) => state)).toEqual([
    'failed',
    'done',
    'failed',
    'queued'
  ])
  expect(counts(failed.views)).toEqual([
    [1, 2, 4],
    [0, 0, 0]
  ])
})

it('counts agents outside every phase, and lets a later title name a phase', () => {
  const send = run()
  send('task_started', { task_type: 'local_workflow' })
  const loose = { type: 'workflow_agent', index: 3, label: 'loose', state: 'start' }
  const { views } = send('task_progress', {
    workflow_progress: [
      agent(1, 'a1', 'start', 1),
      { type: 'workflow_phase', index: 1, title: 'Alpha' },
      agent(2, 'b1', 'start', 1, 2),
      loose
    ]
  })

  expect(views[0].workflow?.phases.map((phase) => phase.title)).toEqual(['Alpha', ''])
  expect(views[0].workflow?.unphased).toEqual({ total: 1, done: 0, failed: 0, queued: 1 })
  expect(decodeAgentChildWorkViews(JSON.parse(JSON.stringify(views)))).toEqual(views)
})

it('counts and keeps an agent whose phase is past the phase cap', () => {
  const send = run()
  send('task_started', { task_type: 'local_workflow' })
  const { views } = send('task_progress', {
    workflow_progress: [
      ...Array.from({ length: 201 }, (_, at) => ({
        type: 'workflow_phase',
        index: at + 1,
        title: `Phase ${at + 1}`
      })),
      agent(1, 'late', 'error', 1, 201)
    ]
  })

  const workflow = views[0].workflow
  expect(workflow?.phases).toHaveLength(200)
  expect(workflow?.unphased).toEqual({ total: 1, done: 0, failed: 1, queued: 0 })
  expect(workflow?.agents).toEqual([{ index: 1, label: 'late', state: 'failed', startedAt: 1 }])
  expect(workflow?.agents[0].phaseIndex).toBeUndefined()

  const view = workflowRunView(views[0])
  expect(view).toMatchObject({ total: 1, failed: 1 })
  expect(view?.phases.at(-1)).toMatchObject({
    index: null,
    agents: [{ index: 1, label: 'late', state: 'failed' }]
  })
})

it('keeps what an agent runs on and does through the wire, and drops malformed facts', () => {
  const send = run()
  send('task_started', { task_type: 'local_workflow' })
  const facts = { model: 'claude-haiku-5-5', tokens: 27_000, toolCalls: 4, startedAt: 5 }
  const { views } = send('task_progress', {
    workflow_progress: [
      {
        ...agent(1, 'a1', 'progress', 5),
        ...facts,
        agentId: 'a26fd6a5a4c4305b4',
        lastToolName: 'Read',
        lastToolSummary: 'src/index.ts'
      },
      {
        ...agent(2, 'a2', 'done', 5),
        agentId: '../../../etc/passwd',
        lastToolName: 'Read',
        tokens: -1,
        toolCalls: 'many',
        durationMs: 1_200
      }
    ]
  })
  expect(views[0].workflow?.agents).toEqual([
    {
      index: 1,
      label: 'a1',
      phaseIndex: 1,
      state: 'running',
      agentId: 'a26fd6a5a4c4305b4',
      toolName: 'Read',
      activity: 'src/index.ts',
      ...facts
    },
    { index: 2, label: 'a2', phaseIndex: 1, state: 'done', startedAt: 5, durationMs: 1_200 }
  ])
  expect(decodeAgentChildWorkViews(JSON.parse(JSON.stringify(views)))).toEqual(views)
  const moved = structuredClone(views)
  moved[0].workflow!.agents[0].activity = 'src/other.ts'
  expect(agentChildWorkViewsEqual(moved, views)).toBe(false)
})
