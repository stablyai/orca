import { rmSync } from 'node:fs'
import { afterEach, expect, it, vi } from 'vitest'
import {
  createDatabase,
  createRuntime,
  PANE_KEY,
  PTY_ID,
  temporaryDirectories,
  TERMINAL_HANDLE
} from '../../../../../../orchestration/mailbox/terminal-pointer/orchestration-mailbox-notification-test-harness'
import { readReusedTerminalPersonHold } from './reused-terminal-person-hold'
import type { AgentStatusIpcPayload } from '../../../../../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { TuiAgent } from '../../../../../../../../shared/agent-launch/catalog/tui-agent'
import { deliverWorkerDispatchPreamble } from './deliver-worker-dispatch-preamble'
import { awaitWorkerAgentInBackground } from './worker-start-background-readiness'
import { cancelWorkerStartWait } from './worker-start-waits'

const DEADLINE_MS = 10 * 60_000
const PAST_DEADLINE_MS = DEADLINE_MS + 5_000
const composer = (text: string) => `\x1b[H\x1b[2J\x1b[20;1H╰─ ${text}`
const report = (state: string) => `\x1b]7501;state=${state}:app=omp\x1b\\`
const WORKING = composer('') + report('working')
const QUESTION = report('blocked')

const cleanups: (() => void)[] = []
afterEach(() => {
  cleanups.splice(0).forEach((cleanup) => cleanup())
  vi.useRealTimers()
  vi.restoreAllMocks()
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

/** A follow-up waiting on a live OMP pane, with its Dispatch and coordinator mail in a real database. */
async function followUp(
  screen: string,
  reusesTerminal = true,
  agent: TuiAgent = 'omp',
  hookState?: AgentStatusIpcPayload['state']
) {
  const hookRows: AgentStatusIpcPayload[] = []
  const db = createDatabase('orca-person-hold-')
  const { runtime, write } = await createRuntime(db, {
    launchAgent: agent,
    foregroundProcess: agent,
    size: { cols: 100, rows: 30 },
    getAgentStatusSnapshotForPane: () => hookRows
  })
  let sequence = 0
  const paint = async (data: string) => {
    runtime.onPtyData(PTY_ID, data, ++sequence)
    await runtime.serializeMainTerminalBuffer(PTY_ID)
  }
  await paint(WORKING)
  // Both load their module on first use, which no fake clock waits for.
  await runtime
    .waitForTerminal(TERMINAL_HANDLE, { condition: 'tui-idle', timeoutMs: 1 })
    .catch(() => {})
  await runtime.isTerminalRunningAgent(TERMINAL_HANDLE)
  await paint(screen)
  vi.useFakeTimers()
  const postHook = (state: AgentStatusIpcPayload['state']) => {
    hookRows[0] = {
      paneKey: PANE_KEY,
      terminalHandle: TERMINAL_HANDLE,
      connectionId: null,
      agentType: agent,
      state,
      prompt: '',
      receivedAt: Date.now(),
      stateStartedAt: Date.now()
    }
  }
  if (hookState) {
    postHook(hookState)
  }
  const runId = db.createRun({
    objective: 'follow up',
    coordinatorHandle: 'term_coordinator',
    coordinatorPaneKey: null
  }).id
  const taskId = db.createTask({ runId, spec: 'next work' }).id
  const { dispatch } = db.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: 3,
    taskId,
    startOptions: {}
  })
  cleanups.push(() => {
    cancelWorkerStartWait(dispatch.id)
    db.close()
  })
  const handOver = vi.fn(async () => {
    await deliverWorkerDispatchPreamble({
      runtime,
      db,
      structuredSession: null,
      terminalHandle: TERMINAL_HANDLE,
      dispatchId: dispatch.id,
      dispatchDepth: 1,
      runId,
      taskId,
      taskSpec: 'next work',
      coordinatorHandle: 'term_coordinator',
      devMode: false,
      requestId: dispatch.id
    })
  })
  const fail = vi.fn(async (_error: unknown, _stage: string) => {})
  awaitWorkerAgentInBackground({
    runtime,
    db,
    dispatchId: dispatch.id,
    terminalHandle: TERMINAL_HANDLE,
    readiness: { agent, reusesTerminal },
    setup: {
      requested: 'not_applicable',
      effective: 'not_applicable',
      source: 'none',
      hookFound: false,
      startupPolicy: 'start-immediately',
      state: 'not_applicable'
    },
    launchedAt: Date.now(),
    handOver,
    bindTerminal: () => {},
    fail
  })
  return {
    runtime,
    paint,
    postHook,
    exit: () => runtime.onPtyExit(PTY_ID, 0, 'mailbox-incarnation', { providerExitObserved: true }),
    handOver,
    write,
    fail,
    dispatchId: dispatch.id,
    state: () => db.getWorkerDispatch(dispatch.id)?.state,
    mail: () => db.db.prepare('SELECT subject, body FROM messages ORDER BY sequence').all()
  }
}

it('holds a follow-up behind an open question past the deadline, says so once, then hands it over once', async () => {
  const worker = await followUp(QUESTION)
  await vi.advanceTimersByTimeAsync(3 * DEADLINE_MS)
  expect(worker.state()).toBe('starting')
  expect(worker.mail()).toEqual([
    {
      subject: 'Worker needs a person before it can start',
      body: expect.stringMatching(
        /is showing a prompt\.[^]*Orca keeps waiting however long they take;[^]*worker-stop --dispatch/
      )
    }
  ])
  expect(worker.handOver).not.toHaveBeenCalled()
  await worker.paint(WORKING)
  await vi.advanceTimersByTimeAsync(DEADLINE_MS)
  expect(worker.handOver).toHaveBeenCalledTimes(1)
  expect(worker.mail()).toHaveLength(1)
})

it('holds a follow-up behind a draft typed while it waits, and hands it over once the draft is sent', async () => {
  const worker = await followUp(QUESTION)
  await vi.advanceTimersByTimeAsync(DEADLINE_MS - 60_000)
  worker.runtime.terminalRunFacts.recordInput(PTY_ID, 'driving', 'half a thought')
  await worker.paint(composer('half a thought') + report('working'))
  await vi.advanceTimersByTimeAsync(65_000)
  expect(worker.state()).toBe('starting')
  expect(worker.mail()).toEqual([
    {
      subject: 'Worker needs a person before it can start',
      body: expect.stringContaining('unexpected text in its composer')
    }
  ])
  expect(worker.handOver).not.toHaveBeenCalled()
  await worker.paint(WORKING)
  await vi.advanceTimersByTimeAsync(5_000)
  expect(worker.handOver).toHaveBeenCalledTimes(1)
})

it('fails a held follow-up as soon as its terminal exits', async () => {
  const worker = await followUp(QUESTION)
  await vi.advanceTimersByTimeAsync(PAST_DEADLINE_MS)
  await worker.exit()
  await vi.advanceTimersByTimeAsync(1_000)
  expect(worker.fail).toHaveBeenCalledTimes(1)
  expect(worker.handOver).not.toHaveBeenCalled()
})

it('never hands over a held follow-up that was stopped', async () => {
  const worker = await followUp(QUESTION)
  await vi.advanceTimersByTimeAsync(PAST_DEADLINE_MS)
  cancelWorkerStartWait(worker.dispatchId)
  await worker.paint(WORKING)
  await vi.advanceTimersByTimeAsync(PAST_DEADLINE_MS)
  expect(worker.handOver).not.toHaveBeenCalled()
})

it('counts an agent that left its question for the shell as gone', async () => {
  const worker = await followUp(QUESTION)
  const read = () =>
    readReusedTerminalPersonHold(
      worker.runtime,
      TERMINAL_HANDLE,
      { agent: 'omp', reusesTerminal: true },
      'agent-interactive-prompt'
    )
  expect(await read()).toBe('agent-interactive-prompt')
  vi.spyOn(worker.runtime, 'readLaunchedAgentForeground').mockResolvedValue('shell')
  expect(await read()).toBeNull()
})

it('still fails a fresh launch at its deadline', async () => {
  const worker = await followUp(QUESTION, false)
  await vi.advanceTimersByTimeAsync(PAST_DEADLINE_MS)
  expect(worker.state()).toBe('failed')
  expect(worker.handOver).not.toHaveBeenCalled()
})

it('never types into a question that only an aged hook row still reports', async () => {
  const worker = await followUp(
    '\x1b]0;OC | session\x07Which database?',
    true,
    'opencode',
    'waiting'
  )
  await vi.advanceTimersByTimeAsync(40 * 60_000)
  expect(worker.state()).toBe('starting')
  expect(worker.write).not.toHaveBeenCalled()
  worker.postHook('done')
  await worker.paint('\x1b[H\x1b[2JDone')
  await vi.advanceTimersByTimeAsync(10_000)
  expect(worker.handOver).toHaveBeenCalledTimes(1)
  expect(worker.write).toHaveBeenCalled()
})

it('waits out a draft left longer than the mail hold, then types the brief once', async () => {
  const worker = await followUp(QUESTION)
  await vi.advanceTimersByTimeAsync(DEADLINE_MS - 60_000)
  worker.runtime.terminalRunFacts.recordInput(PTY_ID, 'driving', 'half a thought')
  await worker.paint(composer('half a thought') + report('working'))
  await vi.advanceTimersByTimeAsync(3 * DEADLINE_MS)
  expect(worker.state()).toBe('starting')
  expect(worker.write).not.toHaveBeenCalled()
  expect(worker.mail()).toHaveLength(1)
  await worker.paint(WORKING)
  await vi.advanceTimersByTimeAsync(5_000)
  expect(
    worker.write.mock.calls.filter(([, data]) => String(data).includes('next work'))
  ).toHaveLength(1)
})

it('goes back to waiting when a draft appears as the brief is handed over', async () => {
  const worker = await followUp(QUESTION)
  await vi.advanceTimersByTimeAsync(5_000)
  const deliver = worker.handOver.getMockImplementation()
  worker.handOver.mockImplementationOnce(async () => {
    await worker.paint(composer('half a thought') + report('working'))
    await deliver?.()
  })
  await worker.paint(WORKING)
  await vi.advanceTimersByTimeAsync(5_000)
  expect(worker.handOver).toHaveBeenCalledTimes(1)
  expect(worker.write).not.toHaveBeenCalled()
  expect(worker.state()).toBe('starting')
  await worker.paint(WORKING)
  await vi.advanceTimersByTimeAsync(5_000)
  expect(worker.handOver).toHaveBeenCalledTimes(2)
  expect(worker.write).toHaveBeenCalled()
})
