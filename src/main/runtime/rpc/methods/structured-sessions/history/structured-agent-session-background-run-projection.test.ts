import { expect, it } from 'vitest'
import type { AgentSessionBackgroundTaskState } from '../../../../../../shared/agent-session/background-tasks/agent-session-background-task-wire'
import { AGENT_SESSION_BACKGROUND_TASK_CHILD_VIEWS_CAPABILITY } from '../../../../../../shared/agent-session/background-tasks/agent-session-background-task-child-views-capability'
import { AGENT_SESSION_BACKGROUND_TASK_FINISHED_RUNS_CAPABILITY } from '../../../../../../shared/agent-session/background-tasks/agent-session-background-task-finished-runs-capability'
import { AGENT_SESSION_BACKGROUND_TASK_ROW_STOP_CAPABILITY } from '../../../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import type { AgentChildWorkView } from '../../../../../../shared/agent-status/child-work/agent-status-child-work-view'
import { workflowRunView } from '../../../../../../shared/agent-status/presentation/workflow-run-view'
import { boundedFrames } from '../../../../../native-chat/agent-session-wire/publication/history/agent-session-bounded-frames'
import { backgroundTaskSubscriberProjection } from './structured-agent-session-background-task-capability'

function run(id: string, ended: boolean, failed: number, others: number): AgentChildWorkView {
  const agents = Array.from({ length: failed + others }, (_, index) => ({
    index: index + 1,
    label: `agent-${index + 1}`,
    phaseIndex: 1,
    // The failures sit last, so a plain head cut would lose them.
    state: index < others ? ('done' as const) : ('failed' as const),
    ...(index < others ? {} : { error: '模型不可用'.repeat(60) })
  }))
  return {
    id,
    kind: 'workflow',
    state: ended ? 'done' : 'working',
    membership: ended ? 'settled' : 'live',
    ...(ended ? { outcome: 'succeeded' as const } : {}),
    firstObservedAt: 1,
    observedAt: 2,
    stoppable: !ended,
    invocation: { invocationId: id, generation: 1 },
    workflow: {
      phases: [
        { index: 1, title: 'Check', total: failed + others, done: others, failed, queued: 0 }
      ],
      agents
    }
  }
}

const phone = (...capabilities: string[]) => ({
  clientKind: 'mobile' as const,
  clientCapabilities: [
    AGENT_SESSION_BACKGROUND_TASK_CHILD_VIEWS_CAPABILITY,
    AGENT_SESSION_BACKGROUND_TASK_ROW_STOP_CAPABILITY,
    ...capabilities
  ]
})

function project(
  reader: Parameters<typeof backgroundTaskSubscriberProjection>[0],
  state: AgentSessionBackgroundTaskState
) {
  const projection = backgroundTaskSubscriberProjection(reader)
  return projection ? projection(state) : state
}

function phoneFrame(state: AgentSessionBackgroundTaskState): AgentSessionBackgroundTaskState {
  const frames = boundedFrames(
    {
      type: 'batch',
      sessionId: 'session',
      batch: {
        cursor: { epoch: 'epoch', sequence: 1 },
        items: [],
        removedItemIds: [],
        submissions: []
      }
    },
    { queued: undefined, backgroundTasks: state }
  )
  const [frame] = frames
  return frame.type === 'batch' ? frame.backgroundTasks! : state
}

it('sends run data only to readers of it, and never lets a large run cost other rows', () => {
  const state: AgentSessionBackgroundTaskState = {
    state: 'monitoring',
    children: [run('live', false, 7, 20)],
    finishedRuns: [run('ended', true, 1, 2)]
  }

  const older = project(phone(), state)!
  expect(older.finishedRuns).toBeUndefined()
  expect(older.children![0].workflow).toBeUndefined()
  expect(project(phone(), { ...state, children: [] })).toBeNull()
  const olderDesktop = project({ ...phone(), clientKind: 'runtime' }, state)!
  expect(olderDesktop.children![0].workflow).toBeUndefined()

  const newer = project(phone(AGENT_SESSION_BACKGROUND_TASK_FINISHED_RUNS_CAPABILITY), state)!
  expect(newer.finishedRuns).toEqual(state.finishedRuns)
  const sent = newer.children![0]
  // Every failure and five others.
  expect(sent.workflow!.agents).toHaveLength(12)
  // What the phone shows first and counts is what the host saw; only the expandable rest is shorter.
  const shown = (view: AgentChildWorkView) => {
    const { phases, ...run } = workflowRunView(view)!
    return { ...run, phases: phases.map(({ rest: _rest, ...phase }) => phase) }
  }
  expect(shown(sent)).toEqual(shown(state.children![0]))
  expect(workflowRunView(sent)!.phases[0].rest).toHaveLength(7)

  const rows = Array.from({ length: 8 }, (_, index) => `run-${index}`)
  for (const ended of [false, true]) {
    const large = rows.map((id) => run(id, ended, 1000, 0))
    const fitted = phoneFrame({
      state: 'monitoring',
      children: ended ? [] : large,
      ...(ended ? { finishedRuns: large } : {})
    })
    const kept = ended ? fitted.finishedRuns! : fitted.children!
    expect(kept.map((view) => view.id)).toEqual(rows)
    expect(kept.map((view) => view.workflow!.phases[0].failed)).toEqual(rows.map(() => 1000))
    expect(fitted.incomplete).toBeUndefined()
    expect(Buffer.byteLength(JSON.stringify(fitted))).toBeLessThan(640 * 1024)
  }
})
