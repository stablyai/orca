import { useState } from 'react'
import { defineFixture } from '../../../../../component-fixtures/component-fixture'
import type { AgentChildWorkView } from '../../../../../../../shared/agent-status/child-work/agent-status-child-work-view'
import { acceptedAgentStatuses } from '@/store/slices/agent-status/status-ownership/accepted-agent-statuses'
import type { AgentStatusEntry } from '#shared/agent-status/contracts/agent-status-types'
import type { WorkerDockRowView } from './WorkerDockRow'
import { workerDockFixturePane } from './worker-dock-pane-fixture'
import {
  AUDIT,
  Dock,
  FAILED_RUN,
  SONNET,
  T0,
  ago,
  child,
  finishedAgent,
  running,
  workflow,
  type Agent
} from './worker-dock-agents-fixture'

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
