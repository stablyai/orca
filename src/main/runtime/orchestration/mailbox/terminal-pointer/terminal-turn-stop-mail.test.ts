import { rmSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  WRITE_ACCEPTED,
  type WriteSettlement
} from '#shared/terminal/pty/lifecycle/pty-write-settlement'
import { eraseRpcMethods, isStreamingMethod } from '../../../rpc/core'
import { ORCHESTRATION_SEND_METHODS } from '../../../rpc/methods/orchestration/messaging/send-methods'
import { ORCHESTRATION_CHECK_METHODS } from '../../../rpc/methods/orchestration/messaging/check-methods'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import { createRootDispatch } from '../../db/root-dispatch-test-fixture'
import type { OrchestrationDb } from '../../db/orchestration-db'
import {
  createDatabase,
  createRuntime,
  isMailboxPointer,
  PANE_KEY,
  PTY_ID,
  SECOND_PTY_ID,
  temporaryDirectories,
  TERMINAL_HANDLE
} from './orchestration-mailbox-notification-test-harness'

// Windows can't prove the agent itself is in front, so it never presses Stop (ordinary mail instead).
const posix = describe.skipIf(process.platform === 'win32')

const ESC = '\x1b'
const COORDINATOR = 'term_coord'
const COORDINATOR_PANE = 'tab_coord:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const INCARNATIONS: Record<string, string> = {
  [PTY_ID]: 'mailbox-incarnation',
  [SECOND_PTY_ID]: 'mailbox-second-incarnation'
}
const TITLES = {
  claude: { working: '⠋ Claude Code', idle: '✳ Claude Code' },
  codex: { working: '⠋ Codex', idle: 'Codex done' },
  opencode: { working: '⠋ OpenCode', idle: 'OpenCode ready' }
}

type Agent = keyof typeof TITLES | 'antigravity'
type Runtime = Awaited<ReturnType<typeof createRuntime>>['runtime']

const methods = eraseRpcMethods([...ORCHESTRATION_SEND_METHODS, ...ORCHESTRATION_CHECK_METHODS])
function call(name: string, params: Record<string, unknown>, runtime: Runtime): Promise<unknown> {
  const method = methods.find((candidate) => candidate.name === name)
  if (!method || isStreamingMethod(method)) {
    throw new Error(`No method ${name}`)
  }
  return Promise.resolve(
    method.handler(method.params ? method.params.parse(params) : undefined, { runtime })
  )
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

/** A real runtime whose worker terminal runs `agent`, with a controller that proves the agent
 *  itself in front and settles each write as `settle` says. */
async function startRuntime(
  agent: Agent,
  db: OrchestrationDb,
  settle?: (data: string) => WriteSettlement | Promise<WriteSettlement>,
  foregroundObservation = true,
  hookRows: AgentStatusIpcPayload[] = []
) {
  const foreground = agent === 'antigravity' ? 'agy' : agent
  const { runtime } = await createRuntime(db, {
    launchAgent: agent,
    foregroundProcess: foreground,
    ...(agent === 'antigravity' ? { size: { cols: 120, rows: 40 } } : {}),
    getPublicAgentStatusSnapshotForPane: () => hookRows
  })
  const writes: { ptyId: string; data: string }[] = []
  const listProcesses = vi.fn(async () => [])
  runtime.parts.ptyHost.setPtyController({
    write: (ptyId, data) => {
      writes.push({ ptyId, data })
      return true
    },
    writeWithSettlement: async (ptyId, data) => {
      writes.push({ ptyId, data })
      return (await settle?.(data)) ?? WRITE_ACCEPTED
    },
    kill: vi.fn(),
    getForegroundProcess: async () => foreground,
    ...(agent === 'antigravity' ? { getSize: () => ({ cols: 120, rows: 40 }) } : {}),
    supportsForegroundObservation: () => foregroundObservation,
    listProcesses,
    inspectProcess: async (ptyId) => ({
      foregroundProcess: foreground,
      hasChildProcesses: true,
      foregroundObservation: {
        ptyId,
        ptyIncarnationId: INCARNATIONS[ptyId],
        authorityGeneration: 'test',
        observationEpoch: 1,
        capturedAgeMs: 0,
        verdict: 'observed',
        source: 'pty-master',
        foregroundKind: 'non-shell',
        processName: foreground
      }
    })
  })
  const paneKeyOf = runtime.parts.records.getTerminalPaneKey.bind(runtime.parts.records)
  vi.spyOn(runtime.parts.records, 'getTerminalPaneKey').mockImplementation((handle) =>
    handle === COORDINATOR ? COORDINATOR_PANE : paneKeyOf(handle)
  )
  await runtime.parts.queries.listTerminals()
  const title = async (ptyId: string, state: 'working' | 'idle' | 'permission') => {
    if (agent === 'antigravity') {
      return
    }
    const text = state === 'permission' ? `${agent} action required` : TITLES[agent][state]
    runtime.parts.ingestion.onPtyData(ptyId, `\x1b]0;${text}\x07`, 1)
    await runtime.parts.screens.serializeMainTerminalBuffer(ptyId)
  }
  const typed = (ptyId = PTY_ID) =>
    writes.filter((write) => write.ptyId === ptyId).map((write) => write.data)
  if (agent !== 'antigravity') {
    await title(PTY_ID, 'working')
  }
  return { runtime, title, typed, listProcesses }
}

/** One Claude, Codex, OpenCode, or Antigravity worker terminal mid-turn on a Dispatch of the coordinator's Run. */
async function setUp(
  agent: Agent,
  options: {
    settle?: (data: string) => WriteSettlement | Promise<WriteSettlement>
    staleDispatchProcess?: boolean
    foregroundObservation?: boolean
    hookRows?: AgentStatusIpcPayload[]
  } = {}
) {
  vi.useFakeTimers()
  const db = createDatabase('orca-turn-stop-')
  const started = await startRuntime(
    agent,
    db,
    options.settle,
    options.foregroundObservation,
    options.hookRows
  )
  const run = db.runs.createRun({
    objective: 'Interrupt a terminal worker',
    coordinatorHandle: COORDINATOR,
    coordinatorPaneKey: COORDINATOR_PANE
  })
  const task = db.tasks.createTask({ spec: 'long tool call', runId: run.id })
  const dispatch = createRootDispatch(
    db,
    task.id,
    TERMINAL_HANDLE,
    PANE_KEY,
    undefined,
    options.staleDispatchProcess
      ? 'an-earlier-process'
      : (started.runtime.parts.records.getTerminalProcessIncarnation(TERMINAL_HANDLE) ?? undefined)
  )
  const send = (interrupt: boolean, subject = 'Pivot') =>
    call(
      'orchestration.send',
      { from: COORDINATOR, to: `dispatch:${dispatch.id}`, subject, body: 'New plan.', interrupt },
      started.runtime
    )
  return { ...started, db, dispatch, send }
}

/** The Codex hook's report that its main agent began a turn at `startedAt`. */
function workingHookRow(startedAt: number): AgentStatusIpcPayload {
  return {
    paneKey: PANE_KEY,
    terminalHandle: TERMINAL_HANDLE,
    connectionId: null,
    agentType: 'codex',
    state: 'working',
    prompt: '',
    receivedAt: startedAt,
    stateStartedAt: startedAt
  }
}

function pointers(typed: string[]): number {
  return typed.filter(isMailboxPointer).length
}

function stops(typed: string[]): number {
  return typed.filter((data) => data === ESC).length
}

posix('send --interrupt to a terminal worker mid-turn', () => {
  it.each(['claude', 'codex'] as const)(
    '%s: presses Stop once, holds the pointer while the turn winds down, then delivers it as the next turn',
    async (agent) => {
      const { db, title, send, typed } = await setUp(agent)
      try {
        const receipt = await send(true)
        expect(receipt).toMatchObject({ interrupt: 'stop requested' })
        await vi.advanceTimersByTimeAsync(2_000)
        expect(typed()).toEqual([ESC])

        await title(PTY_ID, 'idle')
        await vi.advanceTimersByTimeAsync(1_000)
        expect(stops(typed())).toBe(1)
        expect(pointers(typed())).toBe(1)
        expect(typed().at(-1)).toBe('\r')
      } finally {
        db.close()
      }
    }
  )

  it('presses Stop once for a burst of 12 interrupts in one turn, then types one pointer for all', async () => {
    const { db, title, send, typed } = await setUp('codex')
    const reservationReads = vi.spyOn(db.mailboxPointers, 'hasPendingMailboxPointerForPty')
    try {
      for (let i = 0; i < 12; i += 1) {
        await send(true, `Pivot ${i}`)
      }
      await vi.advanceTimersByTimeAsync(2_000)
      expect(typed()).toEqual([ESC])
      // Arm and pre-write only: repeats stop at the spent turn, before admission's SQL and screen reads.
      expect(reservationReads).toHaveBeenCalledTimes(2)

      await title(PTY_ID, 'idle')
      await vi.advanceTimersByTimeAsync(1_000)
      expect(stops(typed())).toBe(1)
      expect(typed().filter(isMailboxPointer)).toEqual([
        expect.stringContaining('12 orchestration messages')
      ])
    } finally {
      db.close()
    }
  })

  it('presses no Stop when the terminal is not provably the Dispatch process, and types ordinary mail', async () => {
    const { db, send, typed } = await setUp('claude', { staleDispatchProcess: true })
    try {
      await send(true)
      await vi.advanceTimersByTimeAsync(3_000)
      expect(stops(typed())).toBe(0)
      expect(pointers(typed())).toBe(1)
    } finally {
      db.close()
    }
  })

  it('delivers the held mail ordinarily after a restart, with no second Stop', async () => {
    const first = await setUp('codex')
    try {
      await first.send(true)
      await vi.advanceTimersByTimeAsync(1_000)
      expect(first.typed()).toEqual([ESC])

      const restarted = await startRuntime('codex', first.db)
      await vi.advanceTimersByTimeAsync(3_000)
      expect(stops(restarted.typed())).toBe(0)
      expect(pointers(restarted.typed())).toBe(1)
    } finally {
      first.db.close()
    }
  })

  it('presses no Stop when a hook-only turn replaces the one it was armed in during the foreground read', async () => {
    const hookRows: AgentStatusIpcPayload[] = []
    const rig = await setUp('codex', { hookRows })
    let finishRead = () => {}
    const read = rig.runtime.parts.agents.readLaunchedAgentForeground.bind(rig.runtime.parts.agents)
    // Only the Stop's own read waits; ordinary delivery's later probes answer at once.
    vi.spyOn(rig.runtime.parts.agents, 'readLaunchedAgentForeground').mockImplementationOnce(
      (...args) =>
        new Promise((resolve) => {
          finishRead = () => resolve(read(...args))
        })
    )
    try {
      await rig.send(true)
      await vi.advanceTimersByTimeAsync(100)
      // The hook reports a turn the title never showed: same title, clock and input.
      hookRows.push(workingHookRow(Date.now()))
      finishRead()
      await vi.advanceTimersByTimeAsync(3_000)
      expect(stops(rig.typed())).toBe(0)

      hookRows.splice(0)
      await rig.title(PTY_ID, 'idle')
      await vi.advanceTimersByTimeAsync(2_000)
      expect(stops(rig.typed())).toBe(0)
      expect(pointers(rig.typed())).toBe(1)
    } finally {
      rig.db.close()
    }
  })
})
