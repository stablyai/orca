import { useState } from 'react'
import { NativeChatBackgroundTasksStatus } from '../NativeChatBackgroundTasksStatus'
import type { AgentChildWorkView } from '../../../../../../../shared/agent-status/child-work/agent-status-child-work-view'
import type { AgentChildWorkWorkflowAgent } from '../../../../../../../shared/agent-status/child-work/agent-status-child-work-workflow'
import type { WorkerDockRowView } from './WorkerDockRow'

// Dev-only: the runs and the strip the agent dock fixtures share.
// Made-up runs, one per provider shape, all through the views every provider's host publishes.
export const T0 = Date.now()
export const ago = (seconds: number) => T0 - seconds * 1000

export function child(
  id: string,
  kind: AgentChildWorkView['kind'],
  description: string,
  startedAt: number,
  extra: Partial<AgentChildWorkView> = {}
): AgentChildWorkView {
  return {
    id,
    providerId: id,
    kind,
    description,
    state: 'working',
    membership: 'live',
    firstObservedAt: startedAt,
    observedAt: T0,
    stoppable: true,
    invocation: { invocationId: `${id}-run`, generation: 1 },
    ...extra
  }
}

export type Agent = Omit<AgentChildWorkWorkflowAgent, 'index' | 'phaseIndex'>

export function workflow(
  phases: [title: string, agents: Agent[]][]
): AgentChildWorkView['workflow'] {
  const agents = phases.flatMap(([, listed], at) =>
    listed.map((agent) => ({ ...agent, phaseIndex: at + 1 }))
  )
  const count = (listed: Agent[], state: Agent['state']) =>
    listed.filter((agent) => agent.state === state).length
  return {
    phases: phases.map(([title, listed], at) => ({
      index: at + 1,
      title,
      total: listed.length,
      done: count(listed, 'done'),
      failed: count(listed, 'failed'),
      queued: count(listed, 'queued')
    })),
    agents: agents.map((agent, at) => ({ ...agent, index: at + 1 }))
  }
}

export const SONNET = 'claude-sonnet-5-6'
const HAIKU = 'claude-haiku-5-5'
export const finishedAgent = (
  id: string,
  label: string,
  tokens: number,
  seconds: number
): Agent => ({
  label,
  state: 'done',
  agentId: id,
  model: HAIKU,
  tokens,
  startedAt: ago(200),
  durationMs: seconds * 1000
})
export const running = (
  id: string,
  label: string,
  toolName: string,
  activity: string,
  tokens: number,
  seconds: number
): Agent => ({
  label,
  state: 'running',
  agentId: id,
  model: SONNET,
  toolName,
  activity,
  tokens,
  startedAt: ago(seconds)
})

export const AUDIT = child('wf-audit', 'workflow', 'Audit slow screens', ago(214), {
  workflow: workflow([
    [
      'Scan',
      [
        finishedAgent('s1', 'scan:sidebar', 18_400, 62),
        finishedAgent('s2', 'scan:terminal', 24_100, 71),
        finishedAgent('s3', 'scan:diff-view', 21_900, 58)
      ]
    ],
    [
      'Verify',
      [
        running('v1', 'verify:sidebar', 'Bash', 'Measure list render time', 41_200, 96),
        running('v2', 'verify:terminal', 'Read', 'src/example/terminal-pane.ts', 33_700, 88),
        running('v3', 'verify:diff-view', 'Grep', 'useMemo', 12_300, 21),
        { label: 'verify:startup', state: 'queued' }
      ]
    ],
    ['Report', []]
  ])
})
export const FAILED_RUN = child('wf-links', 'workflow', 'Check the sample links', ago(300), {
  membership: 'settled',
  state: 'done',
  outcome: 'succeeded',
  settledAt: ago(120),
  stoppable: false,
  workflow: workflow([
    [
      'Check',
      [
        finishedAgent('c1', 'check:guides', 9_100, 31),
        {
          label: 'check:reference',
          state: 'failed',
          agentId: 'c2',
          model: HAIKU,
          tokens: 14_800,
          startedAt: ago(280),
          durationMs: 44_000,
          error: 'The example host refused the connection.'
        }
      ]
    ]
  ])
})

const noop = () => {}
const NO_WORKERS: readonly WorkerDockRowView[] = []

export function Dock({
  views,
  open,
  workers = NO_WORKERS
}: {
  views: AgentChildWorkView[]
  open: boolean
  workers?: readonly WorkerDockRowView[]
}) {
  const [expanded, setExpanded] = useState(open)
  return (
    <NativeChatBackgroundTasksStatus
      sessionId="fixture-session"
      tasks={[]}
      settledTasks={[]}
      childViews={views}
      workerRows={new Map(workers.map((row) => [row.id, row]))}
      workerIdentities={workers}
      supportsTaskStop
      offersStopAll={false}
      stoppingTaskIds={new Set()}
      stoppingAll={false}
      indicatorActive
      isVisible
      expanded={expanded}
      onExpandedChange={setExpanded}
      onStop={noop}
      onShowAgent={noop}
      onShowWorkflowAgent={noop}
      onWorkerAction={noop}
    />
  )
}
