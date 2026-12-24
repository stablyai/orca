import { useEffect, useState } from 'react'
import { defineFixture } from '../../../../../component-fixtures/component-fixture'
import { NativeChatBackgroundTasksStatus } from '../NativeChatBackgroundTasksStatus'
import type { WorkerDockRowView } from './WorkerDockRow'
import type { AgentSessionBackgroundTask } from '../../../../../../../shared/agent-session/background-tasks/agent-session-background-task-wire'
import { workerDockFixturePane } from './worker-dock-pane-fixture'
import type { StructuredSessionRunningCommand } from '../../../../../../../shared/agent-session/view/structured-session-foreground-commands'
import { NativeChatTurnActivityLine } from '../../../messages/reasoning/NativeChatTurnActivityLine'
import { useForegroundCommandPresence } from '../use-foreground-command-presence'

// Made-up chat: two orchestration workers, one subagent and background commands, so the card shows
// workers and background commands as separate groups. No real names, paths or commands.
const SOURCE = '0b7e2c1a-5d3f-4e8a-9c6b-1f2e3d4c5b6a'
const minutes = (count: number) => Date.now() - count * 60_000

function worker(
  index: number,
  name: string,
  title: string,
  state: WorkerDockRowView['state'] = 'running',
  extra: Partial<WorkerDockRowView> = {}
): WorkerDockRowView {
  return {
    kind: 'worker',
    id: `fixture-worker:${index}`,
    dispatchId: `ctx_fixture_${index}`,
    source: SOURCE,
    name,
    title,
    model: 'example-model',
    state,
    changedAt: minutes(index * 3),
    startedAt: minutes(index * 3),
    reason: null,
    settlement: null,
    resultId: null,
    stoppable: true,
    ownerActionsAvailable: true,
    ...extra
  }
}

const WORKERS = [
  worker(1, 'Task A', 'Draft the settings copy'),
  worker(2, 'Task B', 'Check the sample layout')
]
const SUBAGENT: AgentSessionBackgroundTask = {
  id: 'fixture-sub-1',
  kind: 'agent',
  description: 'Look through the example folder',
  state: 'working',
  startedAt: minutes(2),
  stoppable: true
}
const COMMAND: AgentSessionBackgroundTask = {
  id: 'fixture-shell-1',
  kind: 'command',
  description: 'npm run dev',
  state: 'working',
  startedAt: minutes(5),
  stoppable: true
}
const LONG_COMMAND: AgentSessionBackgroundTask = {
  id: 'fixture-shell-2',
  kind: 'command',
  description:
    'npm run test -- --watch --reporter=verbose example/alpha.test.ts example/beta.test.ts example/gamma.test.ts',
  state: 'working',
  startedAt: minutes(1),
  stoppable: true
}
const MONITOR: AgentSessionBackgroundTask = {
  id: 'fixture-monitor-1',
  kind: 'monitor',
  description: 'Watch the example build',
  state: 'monitoring',
  startedAt: minutes(4),
  stoppable: true
}
const FAILED_COMMAND = worker(9, 'Command', 'npm run lint', 'failed', {
  kind: 'command',
  model: null,
  changedAt: minutes(1),
  reason: 'Exited with code 1.',
  settlement: 'fixture-failure-1',
  stoppable: false
})

function dock(
  expanded: boolean,
  {
    workers = [],
    tasks = [],
    offersStopAll = false,
    own = [],
    onExpandedChange = () => {}
  }: {
    workers?: readonly WorkerDockRowView[]
    tasks?: AgentSessionBackgroundTask[]
    offersStopAll?: boolean
    own?: readonly StructuredSessionRunningCommand[]
    onExpandedChange?: (expanded: boolean) => void
  }
) {
  // The pane draws the chip's frame, as a chat's message list does.
  return (
    <NativeChatBackgroundTasksStatus
      sessionId={SOURCE}
      tasks={tasks}
      settledTasks={[]}
      foregroundCommands={own}
      supportsTaskStop={!offersStopAll}
      offersStopAll={offersStopAll}
      stoppingTaskIds={new Set()}
      stoppingAll={false}
      indicatorActive
      isVisible
      expanded={expanded}
      onExpandedChange={onExpandedChange}
      onStop={() => {}}
      workerRows={new Map(workers.map((row) => [row.id, row]))}
      workerIdentities={workers}
      onWorkerAction={noop}
    />
  )
}

const noop = () => {}

function chat(expanded: boolean, input: Parameters<typeof dock>[1]) {
  return workerDockFixturePane(dock(expanded, input))
}

const SUBAGENT_2: AgentSessionBackgroundTask = {
  id: 'fixture-sub-2',
  kind: 'agent',
  description: 'Check the sample tests',
  state: 'working',
  startedAt: minutes(1),
  stoppable: true
}
const AGENTS = { workers: WORKERS, tasks: [SUBAGENT] }
const SUBAGENTS_WITH_COMMANDS = { tasks: [SUBAGENT, SUBAGENT_2, COMMAND, MONITOR] }
const WORKERS_WITH_COMMANDS = { workers: WORKERS, tasks: [COMMAND, MONITOR] }
const COMMANDS = { tasks: [COMMAND, MONITOR] }
const MIXED = { workers: WORKERS, tasks: [SUBAGENT, COMMAND, MONITOR] }

export const agentsOnlyFolded = defineFixture({ width: 420, render: () => chat(false, AGENTS) })
export const subagentsWithCommandsFolded = defineFixture({
  width: 420,
  render: () => chat(false, SUBAGENTS_WITH_COMMANDS)
})
export const subagentsWithCommandsOpen = defineFixture({
  width: 420,
  render: () => chat(true, SUBAGENTS_WITH_COMMANDS)
})
export const workersWithCommandsFolded = defineFixture({
  width: 420,
  render: () => chat(false, WORKERS_WITH_COMMANDS)
})
export const commandsOnlyFolded = defineFixture({ width: 420, render: () => chat(false, COMMANDS) })
export const mixedFolded = defineFixture({ width: 420, render: () => chat(false, MIXED) })
export const agentsOnlyOpen = defineFixture({ width: 420, render: () => chat(true, AGENTS) })
export const commandsOnlyOpen = defineFixture({ width: 420, render: () => chat(true, COMMANDS) })
export const mixedOpen = defineFixture({ width: 420, render: () => chat(true, MIXED) })
export const mixedStopAllOpen = defineFixture({
  width: 420,
  render: () => chat(true, { ...MIXED, offersStopAll: true })
})
export const longCommandOpen = defineFixture({
  width: 420,
  render: () => chat(true, { workers: WORKERS, tasks: [LONG_COMMAND] })
})
export const mixedFailedCommandOpen = defineFixture({
  width: 420,
  render: () => chat(true, { workers: [...WORKERS, FAILED_COMMAND], tasks: [COMMAND] })
})
export const mixedNarrow320 = defineFixture({
  width: 320,
  render: () => chat(true, { ...MIXED, offersStopAll: true })
})
export const mixedNarrow320Folded = defineFixture({ width: 320, render: () => chat(false, MIXED) })

const WORKFLOW: AgentSessionBackgroundTask = {
  id: 'fixture-flow-1',
  kind: 'workflow',
  description: 'Example release flow',
  state: 'working',
  startedAt: minutes(6),
  stoppable: true
}
// The safety net: a foreground command still live after its call ended, state unverified.
const UNVERIFIED: AgentSessionBackgroundTask = {
  id: 'fixture-shell-3',
  kind: 'command',
  description: 'npm run build',
  state: 'unverifiable',
  startedAt: minutes(7),
  stoppable: true
}
const failedWorker = (index: number, title: string) =>
  worker(index, `Task ${index}`, title, 'failed', {
    reason: 'Example failure.',
    settlement: `fixture-settled-${index}`,
    stoppable: false
  })

export const unverifiedCommandOpen = defineFixture({
  width: 420,
  render: () => chat(true, { workers: WORKERS, tasks: [COMMAND, UNVERIFIED] })
})
export const workflowOpen = defineFixture({
  width: 420,
  render: () => chat(true, { workers: WORKERS, tasks: [WORKFLOW, COMMAND] })
})
export const clearFailedWorkersOpen = defineFixture({
  width: 420,
  render: () =>
    chat(true, {
      workers: [
        failedWorker(5, 'Rename the example module'),
        failedWorker(6, 'Update the sample docs'),
        { ...FAILED_COMMAND, settlement: null }
      ],
      tasks: [COMMAND]
    })
})
// A failed worker pair, a failed command Clear leaves, and the chat's own Stop all, at 320.
const ACTIONS_CASE = {
  workers: [
    ...WORKERS,
    failedWorker(5, 'Rename the example module'),
    failedWorker(6, 'Update the sample docs'),
    { ...FAILED_COMMAND, settlement: null }
  ],
  tasks: [SUBAGENT, COMMAND],
  offersStopAll: true
}
export const actionsStopClear320 = defineFixture({
  width: 320,
  render: () => chat(true, ACTIONS_CASE)
})
export const actionsStopClear420 = defineFixture({
  width: 420,
  render: () => chat(true, ACTIONS_CASE)
})
// The same without a failed command, so Clear reads just "Clear failed".
const ACTIONS_SHORT_CASE = { ...ACTIONS_CASE, workers: ACTIONS_CASE.workers.slice(0, 4) }
export const actionsStopClearShort320 = defineFixture({
  width: 320,
  render: () => chat(true, ACTIONS_SHORT_CASE)
})
export const actionsStopClearShort420 = defineFixture({
  width: 420,
  render: () => chat(true, ACTIONS_SHORT_CASE)
})
// Wide enough for the chip's label, Clear and Stop side by side in the header.
export const actionsStopClear560 = defineFixture({
  width: 560,
  render: () => chat(true, ACTIONS_CASE)
})
export const actionsStopClearShort560 = defineFixture({
  width: 560,
  render: () => chat(true, ACTIONS_SHORT_CASE)
})
export const workflowStopAllOpen = defineFixture({
  width: 420,
  render: () => chat(true, { workers: WORKERS, tasks: [WORKFLOW, COMMAND], offersStopAll: true })
})

// Over 30 rows, so the card draws only a window of them: 25 workers then 10 background commands.
const MANY_WORKERS = Array.from({ length: 25 }, (_, index) =>
  worker(20 + index, `Task ${index + 1}`, `Example worker task ${index + 1}`)
)
const MANY_COMMANDS: AgentSessionBackgroundTask[] = Array.from({ length: 10 }, (_, index) => ({
  ...COMMAND,
  id: `fixture-shell-many-${index}`,
  description: `npm run example-${index + 1}`
}))
export const manyMixedOpen = defineFixture({
  width: 420,
  render: () => chat(true, { workers: MANY_WORKERS, tasks: MANY_COMMANDS })
})

// Keyboard: focus the last worker row, press ArrowDown; focus must land on the first command row.
async function arrowFromLastWorker(frame: HTMLElement) {
  const workers = frame.querySelector('[role="group"][aria-label="Workers and subagents"]')
  const last = [...(workers?.querySelectorAll<HTMLElement>('[data-worker-dock-open]') ?? [])].at(-1)
  if (!last) {
    throw new Error('No worker row')
  }
  last.focus({ focusVisible: true })
  last.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }))
  await new Promise((resolve) => setTimeout(resolve, 150))
  const active = document.activeElement
  const commands = frame.querySelector('[role="group"][aria-label="Background commands"]')
  const first = commands?.querySelector<HTMLElement>('[data-worker-dock-open]')
  if (active !== first) {
    throw new Error(
      `ArrowDown from the last worker row focused: ${active?.getAttribute('aria-label')}`
    )
  }
}

export const mixedKeyboard = defineFixture({
  width: 420,
  render: () => chat(true, MIXED),
  interact: arrowFromLastWorker
})

// The main agent waits on its own commands: the island names them beside the transcript's Working line.
const OWN_BUILD: StructuredSessionRunningCommand = {
  id: 'fixture-call-1',
  title: 'Build the example app',
  titleIsCommand: false,
  startedAt: minutes(2)
}
const OWN_TEST: StructuredSessionRunningCommand = {
  id: 'fixture-call-2',
  title: 'npm run test -- example',
  titleIsCommand: true,
  startedAt: minutes(1)
}
const working = (
  <NativeChatTurnActivityLine
    line={{
      thinking: false,
      stopping: false,
      activityText: null,
      waitingFor: null,
      reasoning: null
    }}
  />
)
function ownChat(expanded: boolean, input: Parameters<typeof dock>[1]) {
  return workerDockFixturePane(dock(expanded, input), undefined, { transcriptEnd: working })
}
export const ownCommandFolded = defineFixture({
  width: 420,
  render: () => ownChat(false, { own: [OWN_BUILD] })
})
export const ownCommandsOpen = defineFixture({
  width: 420,
  render: () => ownChat(true, { own: [OWN_BUILD, OWN_TEST], tasks: [COMMAND] })
})
export const ownCommandWithWorkersOpen = defineFixture({
  width: 420,
  render: () => ownChat(true, { workers: WORKERS, own: [OWN_BUILD], tasks: [COMMAND] })
})

// A live island: the presence hook fed by a scripted turn, opening and closing as a chat's does.
type Step = { at: number; commands: readonly StructuredSessionRunningCommand[]; live?: boolean }
const OWN_LINT = { ...OWN_TEST, id: 'fixture-call-3', title: 'npm run lint' }
const TIMELINE: Step[] = [
  { at: 0, commands: [OWN_BUILD] },
  { at: 3_000, commands: [OWN_BUILD, OWN_TEST] },
  { at: 5_000, commands: [] },
  { at: 5_300, commands: [OWN_LINT] },
  { at: 7_000, commands: [], live: false }
]
type Input = Parameters<typeof dock>[1]
const NO_INPUT: Input = {}
function LiveIsland({ steps, input = NO_INPUT }: { steps: Step[]; input?: Input }) {
  const [expanded, setExpanded] = useState(false)
  const [index, setIndex] = useState(0)
  useEffect(() => {
    const timers = steps.map((step, at) => setTimeout(() => setIndex(at), step.at))
    return () => timers.forEach(clearTimeout)
  }, [steps])
  const { commands, live = true } = steps[index]!
  const own = useForegroundCommandPresence(commands, {
    live,
    visible: true,
    movedToBackground: () => false
  })
  return ownChat(expanded, { ...input, own, onExpandedChange: setExpanded })
}
const steady = (commands: Step['commands']): Step[] => [{ at: 0, commands }]
const MANY_OWN = Array.from({ length: 14 }, (_, n) => ({
  ...OWN_TEST,
  id: `own-${n}`,
  title: `check ${n}`
}))
const REMOTE = worker(3, 'Task C', 'Run checks', 'running', { ownerActionsAvailable: false })
const BACKGROUND_MANY = Array.from({ length: 4 }, (_, n) => ({
  ...COMMAND,
  id: `bg-${n}`,
  description: `serve ${n}`
}))
export const liveTimeline = defineFixture({
  width: 420,
  render: () => <LiveIsland steps={TIMELINE} />
})
export const liveInteractive = defineFixture({
  width: 420,
  render: () => (
    <LiveIsland
      steps={steady([OWN_BUILD, OWN_TEST])}
      input={{ workers: WORKERS, tasks: [COMMAND] }}
    />
  )
})
export const liveEmpty = defineFixture({
  width: 420,
  render: () => <LiveIsland steps={steady([])} />
})
export const liveTwentyRows = defineFixture({
  width: 420,
  render: () => (
    <LiveIsland steps={steady(MANY_OWN)} input={{ workers: WORKERS, tasks: BACKGROUND_MANY }} />
  )
})
export const liveNarrow = defineFixture({
  width: 320,
  render: () => <LiveIsland steps={steady([OWN_BUILD, OWN_TEST])} input={{ tasks: [COMMAND] }} />
})
export const liveRemoteLabelled = defineFixture({
  width: 420,
  render: () => (
    <LiveIsland steps={steady([OWN_BUILD])} input={{ workers: [REMOTE], tasks: [COMMAND] }} />
  )
})
