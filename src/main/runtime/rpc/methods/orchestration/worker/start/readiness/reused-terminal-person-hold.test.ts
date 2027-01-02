import { rmSync } from 'node:fs'
import { afterEach, expect, it, vi } from 'vitest'
import { chooseWorkerFollowUpPlacement } from '../../follow-up/worker-follow-up-choice'
import { OrchestrationDb } from '../../../../../../orchestration/db/orchestration-db'
import {
  createDatabase,
  createRuntime,
  PANE_KEY,
  PTY_ID,
  temporaryDirectories,
  TERMINAL_HANDLE,
  WORKTREE_ID
} from '../../../../../../orchestration/mailbox/terminal-pointer/orchestration-mailbox-notification-test-harness'
import { bindPaneFirst } from '../../../../../../terminal/layout/bind-first-pane.test-fixture'
import {
  claudeTerminalHost,
  stubClaudeRows
} from '../../../../../../../providers/foreground/process-rows.test-support'
import { readReusedTerminalPersonHold } from './reused-terminal-person-hold'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import { deliverAndSettleWorkerStartReadiness } from './worker-start-readiness-settlement'
import { createWorkerLaunchReceipt } from '../launch/worker-launch-preferences'
import { OrcaRuntimeService } from '../../../../../../orca-runtime'
import { settleRestartCutStart } from '../../../../../../orchestration/workers/turn-stops/awaiting-worker-start-report'
import { observeUnconfirmedWorkerStart } from '../../../../../../orchestration/workers/turn-stops/unconfirmed-worker-start'
import { handOverWhenReady } from './placed-worker-readiness'
import { awaitWorkerAgentInBackground } from './worker-start-background-readiness'
import { cancelWorkerStartWait } from './worker-start-waits'
import { createWorkerTerminalBinder } from '../placement/worker-placement-topology'
import { WORKER_AUTO_CLOSE_GRACE_MS } from '#shared/orchestration/workers/worker-auto-close'
import { getWorkerTerminalAutoReleaseScheduler } from '../../../../../../orchestration/terminal-authority/release/worker-terminal-auto-release-scheduler'
import { stopSingleWorker } from '../../stop/single-worker-stop'

const DEADLINE_MS = 10 * 60_000
const PAST_DEADLINE_MS = DEADLINE_MS + 5_000
const composer = (text: string) => `\x1b[H\x1b[2J\x1b[20;1H╰─ ${text}`
const report = (state: string) => `\x1b]7501;state=${state}:app=omp\x1b\\`
const WORKING = composer('') + report('working')
const QUESTION = report('blocked')
const CLAUDE_REST_TITLE = '\x1b]0;\u2733 Claude Code\x07'
const CLAUDE_REST = '\x1b[H\x1b[2J\x1b[20;1H\u276f '
const CLAUDE_QUESTION =
  '\x1b[H\x1b[2J  Which color do you prefer?\r\n  \u276f 1. Red\r\n    2. Blue\r\n  Enter to select \u00b7 Esc to cancel'
const CLAUDE_REWIND_MENU =
  '\x1b[H\x1b[2J  \u276f 1. Restore code and conversation\r\n    2. Never mind\r\n  enter to confirm \u00b7 esc to go back'
const SETUP = {
  requested: 'not_applicable',
  effective: 'not_applicable',
  source: 'none',
  hookFound: false,
  startupPolicy: 'start-immediately',
  state: 'not_applicable'
} as const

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
  hookState?: AgentStatusIpcPayload['state'],
  ownedByFinishedWorker = false,
  withinStartCall = false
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
    runtime.parts.ingestion.onPtyData(PTY_ID, data, ++sequence)
    await runtime.parts.screens.serializeMainTerminalBuffer(PTY_ID)
  }
  await paint(WORKING)
  // Both load their module on first use, which no fake clock waits for.
  await runtime.parts.input
    .waitForTerminal(TERMINAL_HANDLE, { condition: 'tui-idle', timeoutMs: 1 })
    .catch(() => {})
  await runtime.parts.agents.isTerminalRunningAgent(TERMINAL_HANDLE)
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
  const reusedProcess = reusesTerminal
    ? runtime.parts.input.getTerminalPromptRequestBinding(TERMINAL_HANDLE)
    : undefined
  const run = db.runs.createRun({
    objective: 'follow up',
    coordinatorHandle: 'term_coordinator',
    coordinatorPaneKey: null
  })
  const startOn = (spec: string, external: boolean) => {
    const task = db.tasks.createTask({ runId: run.id, spec })
    const { dispatch } = db.workerStarts.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: 3,
      taskId: task.id,
      startOptions: external ? { terminal: TERMINAL_HANDLE } : {},
      runtimeEpoch: runtime.parts.host.getRuntimeId()
    })
    const stage = {
      dispatchId: dispatch.id,
      worktreeId: WORKTREE_ID,
      terminalHandle: TERMINAL_HANDLE
    }
    db.workerStages.recordWorkerStage({ ...stage, stage: 'terminal_readying' })
    const bindTerminal = createWorkerTerminalBinder({
      runtime,
      setupStage: { ...stage, db, setup: SETUP, effects: [] },
      authority: undefined,
      external,
      sleptProcessIncarnation: null,
      retained: undefined,
      reusedProcess: external ? reusedProcess : undefined
    })
    return { task, dispatch, bindTerminal }
  }
  const finishWorker = () => {
    const { task, dispatch, bindTerminal } = startOn('earlier work', false)
    bindTerminal()
    db.workerDispatches.markWorkerDispatchReady(dispatch.id)
    db.workerReports.settleWorkerReport({
      taskId: task.id,
      dispatchId: dispatch.id,
      outcome: 'succeeded',
      result: '{}'
    })
    return dispatch.id
  }
  const earlierId = ownedByFinishedWorker ? finishWorker() : ''
  const { task, dispatch, bindTerminal } = startOn('next work', true)
  getWorkerTerminalAutoReleaseScheduler(runtime).holdForStart(dispatch.id, PANE_KEY)
  cleanups.push(() => {
    cancelWorkerStartWait(dispatch.id)
    db.close()
  })
  const handOver = vi.fn(async () => {
    if (!reusedProcess) {
      bindTerminal()
    }
    await deliverAndSettleWorkerStartReadiness({
      runtime,
      db,
      run,
      task,
      dispatchId: dispatch.id,
      dispatchDepth: dispatch.depth,
      structuredSession: null,
      terminalHandle: TERMINAL_HANDLE,
      coordinatorHandle: 'term_coordinator',
      devMode: false,
      requestId: dispatch.id,
      agent,
      launchedAgent: null,
      reusedProcess,
      bindReusedTerminal: reusedProcess && bindTerminal,
      setupReceipt: SETUP,
      launchReceipt: createWorkerLaunchReceipt({ agent }),
      mode: { mode: 'terminal', preferred: 'terminal', reason: 'requested', detail: '' },
      timeoutMs: 60_000,
      readinessDeadline: Date.now() + 60_000,
      effects: [],
      terminalRevealWarning: undefined,
      onStage: () => {}
    })
  })
  const fail = vi.fn(async (_error: unknown, _stage?: string) => {})
  const start = {
    runtime,
    readiness: { agent, reusesTerminal },
    reusedProcess,
    launchedAt: Date.now(),
    handOver,
    bindTerminal,
    fail
  }
  const place = { db, dispatchId: dispatch.id, terminalHandle: TERMINAL_HANDLE, setup: SETUP }
  if (withinStartCall) {
    void handOverWhenReady({
      ...start,
      structuredSession: null,
      workerChat: false,
      inStartupTerminal: false,
      setupStage: { ...place, worktreeId: WORKTREE_ID, effects: [] },
      timeoutMs: 60_000,
      readinessDeadline: Date.now() + 60_000,
      receipt: {
        runId: run.id,
        taskId: task.id,
        launch: createWorkerLaunchReceipt({ agent }),
        mode: { mode: 'terminal', preferred: 'terminal', reason: 'requested', detail: '' }
      },
      onSetupFailed: () => {},
      onHandedOver: () => {}
    }).catch((error: unknown) => fail(error, 'dispatch_input'))
  } else {
    awaitWorkerAgentInBackground({ ...start, ...place })
  }
  return {
    runtime,
    reusedProcess,
    paint,
    postHook,
    exit: () =>
      runtime.parts.exits.onPtyExit(PTY_ID, 0, 'mailbox-incarnation', {
        providerExitObserved: true
      }),
    handOver,
    write,
    fail,
    dispatchId: dispatch.id,
    earlierId,
    custody: (id: string) => db.workerTerminals.getWorkerTerminalResourceByOwner(id),
    state: () => db.workerDispatches.getWorkerDispatch(dispatch.id)?.state,
    failStart: () =>
      db.workerDispatches.failWorkerStart(dispatch.id, 'agent_readiness', 'its agent exited'),
    /** Orca restarts here: the next runtime settles the start and tells its coordinator. */
    restart: () => {
      const { id } = dispatch
      settleRestartCutStart(db, id, new OrcaRuntimeService(), { notifyMessageArrived() {} })
      const host = { getDb: () => db, isWaitingForMail: () => false, notify: () => {} }
      observeUnconfirmedWorkerStart(db, id, { surface: 'terminal' }, host)
    },
    mail: () => db.db.prepare('SELECT subject, body FROM messages ORDER BY sequence').all()
  }
}

function briefsTyped({ write }: Pick<Awaited<ReturnType<typeof followUp>>, 'write'>): number {
  return write.mock.calls.filter(([, data]) => String(data).includes('next work')).length
}

it('holds a follow-up behind an open question past the deadline, says so once, then hands it over once', async () => {
  const worker = await followUp(QUESTION)
  await vi.advanceTimersByTimeAsync(3 * DEADLINE_MS)
  expect(worker.state()).toBe('starting')
  expect(worker.mail()).toEqual([
    {
      subject: 'Worker needs a person before it can start',
      body: expect.stringMatching(/is showing a prompt\.[^]*worker-stop --dispatch/)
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
  worker.runtime.parts.records.terminalRunFacts.recordInput(PTY_ID, 'driving', 'half a thought')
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

it('never types into or takes a process that replaced the one it was waiting on', async () => {
  const worker = await followUp(QUESTION)
  await vi.advanceTimersByTimeAsync(5_000)
  const [tabId, leafId] = PANE_KEY.split(':')
  const ptyId = 'pty-replacement'
  bindPaneFirst(worker.runtime, { worktreeId: WORKTREE_ID, tabId, leafId, ptyId })
  worker.runtime.parts.registry.registerPty(ptyId, WORKTREE_ID, null, {
    tabId,
    leafId,
    incarnationId: 'replacement-incarnation',
    agentLaunchAuthority: { launchToken: 'replacement', launchAgent: 'omp' }
  })
  worker.runtime.parts.records.registerPreAllocatedHandleForPty(ptyId, TERMINAL_HANDLE)
  await worker.runtime.parts.graph.syncWindowGraph(1, {
    tabs: [{ tabId, worktreeId: WORKTREE_ID, title: 'omp', activeLeafId: leafId, layout: null }],
    leaves: [{ tabId, worktreeId: WORKTREE_ID, leafId, paneRuntimeId: 1, ptyId }],
    mountedLeaves: [{ tabId, leafId, paneRuntimeId: 1 }]
  })
  expect(worker.runtime.parts.records.getTerminalPtyIdForHandle(TERMINAL_HANDLE)).toBe(ptyId)
  worker.runtime.parts.ingestion.onPtyData(ptyId, WORKING, 1)
  await vi.advanceTimersByTimeAsync(PAST_DEADLINE_MS)
  expect(worker.write).not.toHaveBeenCalled()
  expect(worker.custody(worker.dispatchId)).toBeUndefined()
})

it('counts an agent that left its question for the shell as gone', async () => {
  const worker = await followUp(QUESTION)
  const read = () =>
    readReusedTerminalPersonHold(
      {
        runtime: worker.runtime,
        terminalHandle: TERMINAL_HANDLE,
        readiness: { agent: 'omp', reusesTerminal: true },
        reusedProcess: worker.reusedProcess
      },
      'agent-interactive-prompt'
    )
  expect(await read()).toBe('agent-interactive-prompt')
  vi.spyOn(worker.runtime.parts.agents, 'readLaunchedAgentForeground').mockResolvedValue('shell')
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

/** Codex 0.180 in a 100x30 terminal, with a side chat beside the conversation. */
const codexWithSideChat = (keyboardIn: 'conversation' | 'side chat') => {
  const composer = (column: number, focused: boolean) =>
    `\x1b[28;${column + 2}HGPT-6.1-Sol medium · ~/scratch\x1b[26;${column}H${focused ? '\x1b[1m›\x1b[22m ' : '›'}`
  const main = composer(1, keyboardIn === 'conversation')
  const side = composer(65, keyboardIn === 'side chat')
  const rule = Array.from({ length: 30 }, (_, row) => `\x1b[${row + 1};64H│`).join('')
  return `\x1b[?1049h\x1b[H\x1b[2J${rule}\x1b[1;66HSide chat ×                   +  ›${keyboardIn === 'side chat' ? main + side : side + main}`
}

it("never types a brief into Codex's side chat, and hands it over once the conversation has the keyboard", async () => {
  const worker = await followUp(codexWithSideChat('side chat'), true, 'codex', 'done')
  await vi.advanceTimersByTimeAsync(40 * 60_000)
  expect(worker.state()).toBe('starting')
  expect(worker.write).not.toHaveBeenCalled()
  await worker.paint(codexWithSideChat('conversation'))
  await vi.advanceTimersByTimeAsync(10_000)
  expect(briefsTyped(worker)).toBe(1)
})

it('waits out a draft left longer than the mail hold, then types the brief once', async () => {
  const worker = await followUp(QUESTION)
  await vi.advanceTimersByTimeAsync(DEADLINE_MS - 60_000)
  worker.runtime.parts.records.terminalRunFacts.recordInput(PTY_ID, 'driving', 'half a thought')
  await worker.paint(composer('half a thought') + report('working'))
  await vi.advanceTimersByTimeAsync(3 * DEADLINE_MS)
  expect(worker.state()).toBe('starting')
  expect(worker.write).not.toHaveBeenCalled()
  expect(worker.mail()).toHaveLength(1)
  await worker.paint(WORKING)
  await vi.advanceTimersByTimeAsync(5_000)
  expect(briefsTyped(worker)).toBe(1)
})

/** A follow-up whose first hand-over was refused over a draft that appeared as it began. */
async function refusedFollowUp() {
  const worker = await followUp(QUESTION, true, 'omp', undefined, true)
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
  return worker
}

it('never takes a terminal that refused the brief, so a stop leaves it open with its earlier worker', async () => {
  const worker = await refusedFollowUp()
  const closeTerminal = vi.spyOn(worker.runtime.parts.tabClose, 'closeTerminal')
  expect(await stopSingleWorker(worker.runtime, worker.dispatchId, undefined)).toMatchObject({
    state: 'stopped',
    processAction: 'none'
  })
  expect(closeTerminal).not.toHaveBeenCalled()
  expect(worker.custody(worker.dispatchId)).toBeUndefined()
  expect(worker.custody(worker.earlierId)).toMatchObject({
    ownership_state: 'owned',
    release_state: 'not_requested',
    prior_owner_dispatch_ids: '[]',
    terminal_handle: TERMINAL_HANDLE
  })
})

it('hands a refused brief over once the draft is cleared, and takes the terminal then', async () => {
  const worker = await refusedFollowUp()
  await vi.advanceTimersByTimeAsync(DEADLINE_MS)
  await worker.paint(WORKING)
  await vi.advanceTimersByTimeAsync(5_000)
  expect(worker.handOver).toHaveBeenCalledTimes(2)
  expect(briefsTyped(worker)).toBe(1)
  expect(worker.custody(worker.dispatchId)?.ownership_state).toBe('owned')
  expect(worker.custody(worker.earlierId)).toBeUndefined()
})

it('waits on when a draft is there as the start call would hand over, keeping the terminal open', async () => {
  const worker = await followUp(
    composer('half a thought') + report('idle'),
    true,
    'omp',
    undefined,
    true,
    true
  )
  const closeTerminal = vi.spyOn(worker.runtime.parts.tabClose, 'closeTerminal')
  await vi.advanceTimersByTimeAsync(3 * DEADLINE_MS)
  expect(worker.handOver).not.toHaveBeenCalled()
  expect(worker.write).not.toHaveBeenCalled()
  expect(worker.state()).toBe('starting')
  expect(closeTerminal).not.toHaveBeenCalled()
  await worker.paint(WORKING)
  await vi.advanceTimersByTimeAsync(5_000)
  expect(worker.fail).not.toHaveBeenCalled()
  expect(worker.handOver).toHaveBeenCalledTimes(1)
  expect(briefsTyped(worker)).toBe(1)
  expect(worker.custody(worker.dispatchId)?.ownership_state).toBe('owned')
})

it('waits on when a draft appears as the start call hands the brief over', async () => {
  const worker = await followUp(WORKING, true, 'omp', undefined, true, true)
  const deliver = worker.handOver.getMockImplementation()
  worker.handOver.mockImplementationOnce(async () => {
    await worker.paint(composer('half a thought') + report('working'))
    await deliver?.()
  })
  await vi.advanceTimersByTimeAsync(DEADLINE_MS)
  expect(worker.handOver).toHaveBeenCalledTimes(1)
  expect(worker.write).not.toHaveBeenCalled()
  expect(worker.fail).not.toHaveBeenCalled()
  expect(worker.state()).toBe('starting')
  await worker.paint(WORKING)
  await vi.advanceTimersByTimeAsync(5_000)
  expect(worker.handOver).toHaveBeenCalledTimes(2)
  expect(briefsTyped(worker)).toBe(1)
})

it('types the brief once after Esc closes a Claude question, which moves no hook or title', async () => {
  const worker = await followUp(CLAUDE_REST_TITLE + CLAUDE_QUESTION, true, 'claude', 'waiting')
  await vi.advanceTimersByTimeAsync(35 * 60_000)
  expect(worker.write).not.toHaveBeenCalled()
  await worker.paint(CLAUDE_REST)
  await vi.advanceTimersByTimeAsync(DEADLINE_MS)
  expect(briefsTyped(worker)).toBe(1)
})

it.each(['all', 'part'])(
  'never types the brief into a menu open in a resting Claude, holding %s of its screen',
  async (held) => {
    const worker = await followUp(CLAUDE_REST_TITLE + CLAUDE_REWIND_MENU, true, 'claude', 'done')
    let hostScreen = CLAUDE_REWIND_MENU
    if (held === 'part') {
      vi.spyOn(worker.runtime.parts.screens, 'prefersProviderSnapshot').mockReturnValue(true)
      Object.assign(worker.runtime.parts.ptyHost.ptyController ?? {}, {
        serializeProviderBuffer: async () => ({
          data: hostScreen,
          cols: 100,
          rows: 30,
          seq: worker.runtime.parts.output.getPtyOutputSequence(PTY_ID)
        })
      })
    }
    await vi.advanceTimersByTimeAsync(35 * 60_000)
    expect(worker.write).not.toHaveBeenCalled()
    hostScreen = CLAUDE_REST
    await worker.paint(CLAUDE_REST)
    await vi.advanceTimersByTimeAsync(DEADLINE_MS)
    expect(briefsTyped(worker)).toBe(1)
  }
)

it('waits out an editor the person opened from Claude, then types the brief once', async () => {
  const worker = await followUp(CLAUDE_REST_TITLE + CLAUDE_QUESTION, true, 'claude', 'waiting')
  const { ptyHost } = worker.runtime.parts
  ptyHost.setPtyController({
    ...ptyHost.ptyController!,
    ...claudeTerminalHost(PTY_ID, 'mailbox-incarnation')
  })
  stubClaudeRows('open')
  worker.postHook('done')
  await worker.paint('\x1b[?1049h\x1b[H\x1b[2Jhalf a thought\r\n~\x1b[H')
  await vi.advanceTimersByTimeAsync(3 * DEADLINE_MS)
  expect(worker.state()).toBe('starting')
  expect(worker.handOver).not.toHaveBeenCalled()
  stubClaudeRows()
  await worker.paint(`\x1b[?1049l${CLAUDE_REST}`)
  await vi.advanceTimersByTimeAsync(DEADLINE_MS)
  expect(briefsTyped(worker)).toBe(1)
})

it.each(['can', 'cannot'])(
  'never types under a Claude question it %s read when the rest title came after its hook',
  async (reading) => {
    const worker = await followUp(CLAUDE_QUESTION, true, 'claude', 'waiting')
    vi.spyOn(worker.runtime.parts.screens, 'prefersProviderSnapshot').mockReturnValue(
      reading === 'cannot'
    )
    await vi.advanceTimersByTimeAsync(1_000)
    await worker.paint(CLAUDE_REST_TITLE)
    await vi.advanceTimersByTimeAsync(4 * DEADLINE_MS)
    expect(worker.write).not.toHaveBeenCalled()
    expect(worker.state()).toBe('starting')
    worker.postHook('done')
    await worker.paint(CLAUDE_REST)
    await vi.advanceTimersByTimeAsync(DEADLINE_MS)
    expect(briefsTyped(worker)).toBe(1)
  }
)

it('waits on a Claude question already open within the start call, then types the brief once', async () => {
  const screen = CLAUDE_REST_TITLE + CLAUDE_QUESTION
  const worker = await followUp(screen, true, 'claude', 'waiting', false, true)
  await vi.advanceTimersByTimeAsync(DEADLINE_MS)
  expect(worker.fail).not.toHaveBeenCalled()
  expect(worker.write).not.toHaveBeenCalled()
  expect(worker.state()).toBe('starting')
  expect(worker.mail()).toHaveLength(1)
  worker.postHook('done')
  await worker.paint(CLAUDE_REST)
  await vi.advanceTimersByTimeAsync(10_000)
  expect(briefsTyped(worker)).toBe(1)
  expect(worker.mail()).toHaveLength(1)
})

it('keeps the terminal of a worker whose turn is still finishing after its report', async () => {
  const { db, runtime, dispatch, latest, resource } = await settledAntigravityWorker({
    foregroundProcess: 'agy'
  })
  vi.spyOn(runtime.parts.workers, 'isWorkerAgentInTurn').mockReturnValue(true)
  vi.spyOn(runtime.parts.agents, 'isTerminalRunningAgent')
    .mockResolvedValueOnce(false)
    .mockResolvedValue(true)
  vi.useFakeTimers()

  const placement = chooseWorkerFollowUpPlacement(runtime, db, latest, resource, {
    admit: () => {},
    requested: () => {}
  })
  await Promise.all([
    expect(placement).resolves.toMatchObject({ delivery: 'follow_up', terminal: TERMINAL_HANDLE }),
    vi.advanceTimersByTimeAsync(1_000)
  ])
  expect(db.workerTerminals.getWorkerTerminalResourceByOwner(dispatch.id)?.ownership_state).toBe(
    'owned'
  )
})

async function settledAntigravityWorker(options?: {
  foregroundProcess?: string | (() => Promise<string | null>)
  checkHookAgentPresence?: (paneKey: string) => Promise<'live' | 'unverifiable' | 'exited' | null>
}) {
  const db = new OrchestrationDb(':memory:')
  cleanups.push(() => db.close())
  const { runtime } = await createRuntime(db, {
    launchAgent: 'antigravity',
    foregroundProcess: options?.foregroundProcess,
    checkHookAgentPresence: options?.checkHookAgentPresence
  })
  const run = db.runs.createRun({
    objective: 'Follow up on a completed task',
    coordinatorHandle: 'term_coordinator',
    coordinatorPaneKey: null
  })
  const { task, dispatch } = db.workerStarts.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: 3,
    taskSpec: 'Earlier work',
    taskRunId: run.id,
    startOptions: { agent: 'antigravity' },
    runtimeEpoch: runtime.parts.host.getRuntimeId()
  })
  const setupStage = {
    db,
    dispatchId: dispatch.id,
    worktreeId: WORKTREE_ID,
    terminalHandle: TERMINAL_HANDLE,
    setup: SETUP,
    effects: []
  }
  db.workerStages.recordWorkerStage({ ...setupStage, stage: 'terminal_readying' })
  createWorkerTerminalBinder({
    runtime,
    setupStage,
    authority: undefined,
    external: false,
    sleptProcessIncarnation: null,
    retained: undefined,
    reusedProcess: undefined
  })()
  db.workerDispatches.markWorkerDispatchReady(dispatch.id)
  db.workerReports.settleWorkerReport({
    taskId: task.id,
    dispatchId: dispatch.id,
    outcome: 'succeeded',
    result: '{}'
  })
  const latest = db.dispatches.getDispatchContextById(dispatch.id)!
  const resource = db.workerTerminals.getWorkerTerminalResourceByOwner(dispatch.id)!
  return { db, runtime, run, dispatch, latest, resource }
}

it('aborts the turn-end wait with follow_up_claimed when a racing send claims the follow-up first', async () => {
  const { db, runtime, run, dispatch, latest, resource } = await settledAntigravityWorker({
    foregroundProcess: 'agy'
  })
  vi.spyOn(runtime.parts.workers, 'isWorkerAgentInTurn').mockReturnValue(true)
  vi.spyOn(runtime.parts.agents, 'isTerminalRunningAgent').mockResolvedValue(false)
  const closeTerminal = vi.spyOn(runtime.parts.tabClose, 'closeTerminal')
  vi.useFakeTimers()

  const placement = chooseWorkerFollowUpPlacement(runtime, db, latest, resource, {
    admit: () => {},
    requested: () => {}
  })
  const settled = placement.catch((error: unknown) => error)
  await vi.advanceTimersByTimeAsync(100)
  const winner = db.workerStarts.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: 3,
    taskSpec: 'Winning follow-up',
    taskRunId: run.id,
    startOptions: { agent: 'antigravity', terminal: TERMINAL_HANDLE },
    runtimeEpoch: runtime.parts.host.getRuntimeId(),
    followUpOf: dispatch.id
  })
  await vi.advanceTimersByTimeAsync(300)
  expect(await settled).toMatchObject({
    code: 'follow_up_claimed',
    data: { followUpDispatchId: winner.dispatch.id }
  })
  expect(closeTerminal).not.toHaveBeenCalled()
})

it('closes the leftover shell when hook presence proves the agent exited despite a stale in-turn signal', async () => {
  const { db, runtime, dispatch, latest, resource } = await settledAntigravityWorker({
    foregroundProcess: 'zsh',
    checkHookAgentPresence: async () => 'exited'
  })
  vi.spyOn(runtime.parts.workers, 'isWorkerAgentInTurn').mockReturnValue(true)
  vi.spyOn(runtime.parts.agents, 'isTerminalRunningAgent').mockResolvedValue(false)
  const closeTerminal = vi.spyOn(runtime.parts.tabClose, 'closeTerminal').mockResolvedValue({
    handle: TERMINAL_HANDLE,
    tabId: PANE_KEY.split(':')[0],
    ptyKilled: true
  })

  const placement = await chooseWorkerFollowUpPlacement(runtime, db, latest, resource, {
    admit: () => {},
    requested: () => {}
  })
  expect(placement).toMatchObject({ delivery: 'started_fresh', agent: 'antigravity' })
  expect(closeTerminal).toHaveBeenCalledTimes(1)
  expect(db.workerTerminals.getWorkerTerminalResourceByOwner(dispatch.id)?.release_state).toBe(
    'released'
  )
})

it('refuses as worker_unverifiable instead of closing a live terminal whose foreground cannot be read', async () => {
  const { db, runtime, dispatch, latest, resource } = await settledAntigravityWorker({
    foregroundProcess: async () => null
  })
  vi.spyOn(runtime.parts.workers, 'isWorkerAgentInTurn').mockReturnValue(false)
  vi.spyOn(runtime.parts.agents, 'isTerminalRunningAgent').mockResolvedValue(false)
  const closeTerminal = vi.spyOn(runtime.parts.tabClose, 'closeTerminal')

  await expect(
    chooseWorkerFollowUpPlacement(runtime, db, latest, resource, {
      admit: () => {},
      requested: () => {}
    })
  ).rejects.toMatchObject({
    code: 'worker_unverifiable',
    data: { effectsApplied: false }
  })
  expect(closeTerminal).not.toHaveBeenCalled()
  expect(db.workerTerminals.getWorkerTerminalResourceByOwner(dispatch.id)?.ownership_state).toBe(
    'owned'
  )
})

it('does not release a leftover shell while an explicit start is claiming it', async () => {
  const { db, runtime, run, latest, resource } = await settledAntigravityWorker({
    foregroundProcess: 'zsh'
  })
  const closeTerminal = vi.spyOn(runtime.parts.tabClose, 'closeTerminal')
  vi.spyOn(runtime.parts.agents, 'checkTerminalAgentPresence').mockImplementationOnce(async () => {
    db.workerStarts.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: 3,
      taskSpec: 'Explicit start',
      taskRunId: run.id,
      startOptions: { agent: 'antigravity', terminal: TERMINAL_HANDLE },
      runtimeEpoch: runtime.parts.host.getRuntimeId()
    })
    return 'exited'
  })

  await expect(
    chooseWorkerFollowUpPlacement(runtime, db, latest, resource, {
      admit: () => {},
      requested: () => {}
    })
  ).rejects.toMatchObject({ code: 'terminal_busy', data: { effectsApplied: false } })
  expect(closeTerminal).not.toHaveBeenCalled()
  expect(db.workerTerminals.getWorkerTerminalResource(resource.id)?.release_state).toBe(
    'not_requested'
  )
})

/** A draft left in a finished worker's terminal before its follow-up could try a hand-over. */
async function draftedFollowUp() {
  const worker = await followUp(QUESTION, true, 'omp', undefined, true)
  const closeTerminal = vi
    .spyOn(worker.runtime.parts.tabClose, 'closeTerminal')
    .mockRejectedValue(new Error('not closed in this test'))
  await worker.paint(composer('half a thought') + report('idle'))
  await vi.advanceTimersByTimeAsync(3 * WORKER_AUTO_CLOSE_GRACE_MS)
  expect(worker.state()).toBe('starting')
  expect(worker.handOver).not.toHaveBeenCalled()
  return { ...worker, closeTerminal }
}

it("never auto-closes a finished worker's terminal while a follow-up waits on it", async () => {
  const worker = await draftedFollowUp()
  await vi.advanceTimersByTimeAsync(3 * DEADLINE_MS)
  expect(worker.state()).toBe('starting')
  expect(worker.closeTerminal).not.toHaveBeenCalled()
})

it.each(['stopped', 'failed'] as const)(
  'gives the earlier worker a full countdown once the waiting follow-up is %s',
  async (end) => {
    const worker = await draftedFollowUp()
    if (end === 'stopped') {
      await stopSingleWorker(worker.runtime, worker.dispatchId, undefined)
    } else {
      worker.failStart()
    }
    expect(worker.state()).toBe(end)
    await vi.advanceTimersByTimeAsync(WORKER_AUTO_CLOSE_GRACE_MS - 5_000)
    expect(worker.closeTerminal).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(worker.closeTerminal).toHaveBeenCalled()
  }
)

it('tells the coordinator once when a restart cuts a follow-up as its brief is typed', async () => {
  const worker = await followUp(WORKING)
  worker.write.mockImplementationOnce(() => {
    worker.restart()
    return true
  })
  await vi.advanceTimersByTimeAsync(30_000)
  expect(worker.write).toHaveBeenCalled()
  expect(worker.mail()).toEqual([
    {
      subject: "Worker's brief may not have been submitted",
      body: expect.any(String)
    }
  ])
})

it('fails a follow-up a restart cuts before its brief is typed, and says so once', async () => {
  const worker = await followUp(WORKING)
  vi.spyOn(worker.runtime.parts.input, 'sendTerminalAgentPrompt').mockImplementationOnce(
    async () => {
      worker.restart()
      throw new Error('request_aborted')
    }
  )
  await vi.advanceTimersByTimeAsync(30_000)
  expect(worker.write).not.toHaveBeenCalled()
  expect(worker.state()).toBe('failed')
  expect(worker.mail()).toHaveLength(1)
})
