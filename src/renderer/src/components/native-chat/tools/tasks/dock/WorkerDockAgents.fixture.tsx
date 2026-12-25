import { useState } from 'react'
import { defineFixture } from '../../../../../component-fixtures/component-fixture'
import { NativeChatBackgroundTasksStatus } from '../NativeChatBackgroundTasksStatus'
import type { AgentChildWorkView } from '../../../../../../../shared/agent-status/child-work/agent-status-child-work-view'
import type { AgentChildWorkWorkflowAgent } from '../../../../../../../shared/agent-status/child-work/agent-status-child-work-workflow'
import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import type { AgentStatusEntry } from '#shared/agent-status/contracts/agent-status-types'
import type { WorkerDockRowView } from './WorkerDockRow'
import { workerDockFixturePane } from './worker-dock-pane-fixture'

// Made-up runs, one per provider shape, all through the views every provider's host publishes.
const T0 = Date.now()
const ago = (seconds: number) => T0 - seconds * 1000

function child(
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

type Agent = Omit<AgentChildWorkWorkflowAgent, 'index' | 'phaseIndex'>

function workflow(phases: [title: string, agents: Agent[]][]): AgentChildWorkView['workflow'] {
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

const SONNET = 'claude-sonnet-5-6'
const HAIKU = 'claude-haiku-5-5'
const finishedAgent = (id: string, label: string, tokens: number, seconds: number): Agent => ({
  label,
  state: 'done',
  agentId: id,
  model: HAIKU,
  tokens,
  startedAt: ago(200),
  durationMs: seconds * 1000
})
const running = (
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

const AUDIT = child('wf-audit', 'workflow', 'Audit slow screens', ago(214), {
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
const FAILED_RUN = child('wf-links', 'workflow', 'Check the sample links', ago(300), {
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

const operation = (toolName: string, input: string): AgentChildWorkView['operation'] => ({
  toolName,
  input,
  basis: 'open',
  observedAt: T0
})
const CODEX = [
  child('codex-1', 'agent', 'Trace the resize path', ago(132), {
    model: 'gpt-5.5',
    effort: 'high',
    totalTokens: 88_300,
    operation: operation('shell', 'rg -n onResize src/example')
  }),
  child('codex-2', 'agent', 'Review the example tests', ago(65), {
    model: 'gpt-5.5',
    effort: 'medium',
    totalTokens: 19_200,
    lastMessage: 'Two of the sample tests never await their setup.'
  })
]
const ANTIGRAVITY = [
  child('agy-1', 'agent', 'Map the settings screens', ago(47), {
    totalTokens: 31_500,
    operation: operation('Read', 'src/example/settings.tsx')
  }),
  child('agy-2', 'agent', 'Check keyboard focus order', ago(44), {
    operation: operation('Bash', 'npm run example:focus')
  })
]

const noop = () => {}
const NO_WORKERS: readonly WorkerDockRowView[] = []

const MANY = Array.from({ length: 8 }, (_, at) =>
  child(`many-${at}`, 'agent', `Audit example module ${at + 1}`, ago(30 + at * 17), {
    model: SONNET,
    totalTokens: 9_000 + at * 6_100,
    operation: operation(at % 2 ? 'Read' : 'Bash', at % 2 ? `src/example/${at}.ts` : 'npm test')
  })
)

function worker(
  id: string,
  title: string,
  agent: string,
  model: string,
  state: WorkerDockRowView['state'],
  extra: Partial<WorkerDockRowView> = {}
): WorkerDockRowView {
  return {
    kind: 'worker',
    id,
    dispatchId: `ctx_${id}`,
    source: 'fixture-session',
    name: agent,
    title,
    agent,
    model,
    state,
    changedAt: ago(140),
    startedAt: ago(140),
    reason: null,
    settlement: null,
    resultId: null,
    stoppable: true,
    ownerActionsAvailable: true,
    paneKey: `pane:${id}`,
    ...extra
  }
}
const WORKERS = [
  worker('w1', 'Review the example dock', 'codex', 'gpt-6.3-astra', 'running'),
  worker('w2', 'Check the sample keyboard flow', 'claude', 'claude-opus-5-6', 'running', {
    progressNote: 'Two of five flows checked'
  }),
  worker('w3', 'Measure example list scrolling', 'antigravity', '', 'idle'),
  worker('w4', 'Port the sample theme', 'codex', 'gpt-6.3-astra', 'failed', {
    reason: 'The example build failed.',
    settlement: 'fixture'
  })
]
const status = (id: string, toolName: string, toolInput: string): AgentStatusEntry => ({
  paneKey: `pane:${id}`,
  state: 'working',
  prompt: '',
  updatedAt: T0,
  stateStartedAt: ago(140),
  stateHistory: [],
  toolName,
  toolInput
})

function Dock({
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

const chat = (views: AgentChildWorkView[], width = 620, open = true) =>
  defineFixture({
    width,
    render: () => workerDockFixturePane(<Dock views={views} open={open} />)
  })

export const workflowRunning = chat([AUDIT])
export const workflowFolded = chat([AUDIT, FAILED_RUN], 620, false)
export const workflowWithFailures = chat([AUDIT, FAILED_RUN])
const lane = (
  id: string,
  name: string,
  done: number,
  total: number,
  started: number,
  tokens: number
) =>
  child(id, 'workflow', name, ago(started), {
    totalTokens: tokens,
    workflow: workflow([
      [
        'Build',
        Array.from({ length: Math.min(3, total) }, (_, at) =>
          at < done
            ? finishedAgent(`${id}-b${at}`, `build:${at + 1}`, 21_000, 60)
            : running(`${id}-b${at}`, `build:${at + 1}`, 'Bash', 'Run the sample checks', 9_000, 40)
        )
      ],
      [
        'Review',
        Array.from({ length: Math.max(0, total - 3) }, (_, at) =>
          at + 3 < done
            ? finishedAgent(`${id}-r${at}`, `review:${at + 1}`, 21_000, 60)
            : running(`${id}-r${at}`, `review:${at + 1}`, 'Read', 'src/example/list.ts', 9_000, 40)
        )
      ]
    ])
  })
export const manyWorkflows = chat(
  [
    lane('l1', 'sample-lane-rework', 4, 5, 2001, 602_900),
    lane('l2', 'sample-lane-rework', 2, 3, 2000, 678_500),
    lane('l3', 'sample-lane-rework', 3, 4, 1999, 500_600),
    lane('l4', 'sample-lane-rework', 5, 6, 1996, 352_200),
    FAILED_RUN,
    lane('l5', 'example-issue-repro', 0, 1, 1993, 56_300),
    lane('l6', 'example-issue-repro', 0, 1, 1991, 280_600),
    lane('l7', 'sample-lane-rework', 0, 1, 1248, 288_300)
  ],
  720
)
// One press per step: agents finish and fail, a phase and then a second run start.
const STEPS = [
  [lane('g1', 'sample-lane-rework', 1, 2, 90, 21_000)],
  [lane('g1', 'sample-lane-rework', 2, 3, 95, 42_000)],
  [lane('g1', 'sample-lane-rework', 3, 5, 120, 96_000)],
  [lane('g1', 'sample-lane-rework', 4, 6, 140, 120_000), FAILED_RUN]
]
function GrowingDock() {
  const [step, setStep] = useState(0)
  return (
    <>
      <button type="button" data-step={step} onClick={() => setStep((step + 1) % STEPS.length)}>
        Next step
      </button>
      <Dock views={STEPS[step]} open />
    </>
  )
}
export const workflowGrowing = defineFixture({
  width: 620,
  render: () => workerDockFixturePane(<GrowingDock />)
})
// The bar at every size: done, failed, working and queued agents in each run.
const sized = (total: number, done: number, failed: number, live: number) =>
  child(`size-${total}`, 'workflow', `${total} sample agents`, ago(400 + total), {
    workflow: workflow([
      [
        'Check',
        Array.from({ length: total }, (_, at): Agent => {
          const label = `check:${at + 1}`
          if (at < done) {
            return finishedAgent(`z${total}-${at}`, label, 9_000, 30)
          }
          if (at < done + failed) {
            return { label, state: 'failed', error: 'The sample check timed out.' }
          }
          return at < done + failed + live
            ? running(`z${total}-${at}`, label, 'Read', 'src/example/list.ts', 9_000, 40)
            : { label, state: 'queued' }
        })
      ]
    ])
  })
export const workflowSizes = chat([
  sized(1, 0, 0, 1),
  sized(5, 3, 0, 1),
  sized(16, 7, 1, 4),
  sized(24, 11, 2, 6),
  sized(40, 18, 1, 10)
])
export const workflowNarrow = chat([AUDIT], 340)
const ended = (view: AgentChildWorkView, lastMessage?: string): AgentChildWorkView => ({
  ...view,
  state: 'done',
  membership: 'settled',
  outcome: 'succeeded',
  settledAt: ago(60),
  stoppable: false,
  operation: undefined,
  ...(lastMessage ? { lastMessage } : {})
})
const FINISHED = [
  ended(CODEX[0], 'The sample pane resizes once per frame.'),
  ended(CODEX[1]),
  ended(lane('done-run', 'sample-lane-rework', 5, 5, 400, 120_000))
]
export const finished = chat(FINISHED, 620, false)
export const finishedOpen = chat(FINISHED)
export const codexAgents = chat(CODEX)
export const antigravityAgents = chat(ANTIGRAVITY)
export const manyAgents = chat(MANY)
export const orchestrationWorkers = defineFixture({
  width: 620,
  store: {
    agentStatusByPaneKey: acceptedAgentStatuses([
      ['pane:w1', status('w1', 'Bash', 'pnpm test src/example/dock')],
      ['pane:w2', status('w2', 'Read', 'src/example/keyboard.ts')]
    ])
  },
  render: () => workerDockFixturePane(<Dock views={[]} open workers={WORKERS} />)
})
