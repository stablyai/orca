/* eslint-disable max-lines -- Why: terminal-pointer regressions share one end-to-end runtime harness; splitting the harness would add more setup than coverage. */
import { readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  WRITE_ACCEPTED,
  writeRefused,
  writeUnverifiable,
  type WriteSettlement
} from '../../../../../shared/terminal/pty/lifecycle/pty-write-settlement'
import { eraseRpcMethods, isStreamingMethod } from '../../../rpc/core'
import { ORCHESTRATION_SEND_METHODS } from '../../../rpc/methods/orchestration/messaging/send-methods'
import { ORCHESTRATION_CHECK_METHODS } from '../../../rpc/methods/orchestration/messaging/check-methods'
import { ORCHESTRATION_DELIVERY_BATCH_LIMIT } from '../../db/messages/mailbox-routing-page'
import type { AgentStatusIpcPayload } from '../../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { createRootDispatch, reattachDispatchConsumer } from '../../db/root-dispatch-test-fixture'
import type { OrchestrationDb } from '../../db/orchestration-db'
import {
  createDatabase,
  createRuntime,
  isMailboxPointer,
  PANE_KEY,
  PTY_ID,
  registerSecondPane,
  SECOND_PANE_KEY,
  SECOND_PTY_ID,
  SECOND_TERMINAL_HANDLE,
  sqliteFor,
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
const AGY_FIXTURES = join(__dirname, '..', '..', '..', '__fixtures__')
const AGY_BUSY_SCREEN = readFileSync(join(AGY_FIXTURES, 'antigravity-busy-mid-turn.txt'), 'utf8')
const AGY_IDLE_SCREEN = readFileSync(join(AGY_FIXTURES, 'antigravity-busy-turn-ended.txt'), 'utf8')
const AGY_RULE = '─'.repeat(60)
const AGY_QUESTION_MENU = [
  '\x1b[H\x1b[2J\x1b[10;1H',
  AGY_RULE,
  '> Use ask_question to pick a color',
  'Question',
  AGY_RULE,
  'Question 1/1: Pick a color:',
  '> 1. Red',
  '  2. Blue',
  '  ↑/↓ Navigate · enter Select · esc Skip',
  'esc to cancel'
].join('\r\n')

type Agent = keyof typeof TITLES | 'antigravity'
type Runtime = Awaited<ReturnType<typeof createRuntime>>['runtime']
type Rig = Awaited<ReturnType<typeof setUp>>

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
  runtime.setPtyController({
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
  const paneKeyOf = runtime.getTerminalPaneKey.bind(runtime)
  vi.spyOn(runtime, 'getTerminalPaneKey').mockImplementation((handle) =>
    handle === COORDINATOR ? COORDINATOR_PANE : paneKeyOf(handle)
  )
  await runtime.listTerminals()
  const title = async (ptyId: string, state: 'working' | 'idle' | 'permission') => {
    if (agent === 'antigravity') {
      return
    }
    const text = state === 'permission' ? `${agent} action required` : TITLES[agent][state]
    runtime.onPtyData(ptyId, `\x1b]0;${text}\x07`, 1)
    await runtime.serializeMainTerminalBuffer(ptyId)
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
  const run = db.createRun({
    objective: 'Interrupt a terminal worker',
    coordinatorHandle: COORDINATOR,
    coordinatorPaneKey: COORDINATOR_PANE
  })
  const task = db.createTask({ spec: 'long tool call', runId: run.id })
  const dispatch = createRootDispatch(
    db,
    task.id,
    TERMINAL_HANDLE,
    PANE_KEY,
    undefined,
    options.staleDispatchProcess
      ? 'an-earlier-process'
      : (started.runtime.getTerminalProcessIncarnation(TERMINAL_HANDLE) ?? undefined)
  )
  const send = (interrupt: boolean, subject = 'Pivot') =>
    call(
      'orchestration.send',
      { from: COORDINATOR, to: `dispatch:${dispatch.id}`, subject, body: 'New plan.', interrupt },
      started.runtime
    )
  return { ...started, db, dispatch, send }
}

/** The pruning path a disconnected record takes without an exit callback. */
function pruneRecord(runtime: Runtime, ptyId: string): void {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: drives the runtime's own protected pruning step on its own record.
  const internals = runtime as unknown as { dropDisconnectedPtyRecord(id: string): void }
  internals.dropDisconnectedPtyRecord(ptyId)
}

/** The connection verdict an owner inventory gives a terminal it no longer reaches. */
function disconnectRecord(runtime: Runtime, ptyId: string): void {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: drives the runtime's own protected connection setter on its own record.
  const internals = runtime as unknown as {
    ptysById: Map<string, unknown>
    setPtyConnected(pty: unknown, connected: boolean): void
  }
  internals.setPtyConnected(internals.ptysById.get(ptyId), false)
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

function agyHookRow(
  state: 'working' | 'done',
  at: number,
  turnStartedAt?: number
): AgentStatusIpcPayload {
  return {
    paneKey: PANE_KEY,
    terminalHandle: TERMINAL_HANDLE,
    connectionId: null,
    agentType: 'antigravity',
    state,
    prompt: '',
    receivedAt: at,
    stateStartedAt: at,
    ...(turnStartedAt !== undefined ? { turnStartedAt } : {})
  }
}

/** Mailboxes waiting on a later redrive in the pointer delivery's own state. */
function parkedMailboxes(runtime: Runtime): number {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reads the runtime's own pointer state to prove nothing outlives a hold.
  const internals = runtime as unknown as {
    orchestrationMailboxPointerDelivery: { state: { parkedTypesByMailbox: Map<string, unknown> } }
  }
  return internals.orchestrationMailboxPointerDelivery.state.parkedTypesByMailbox.size
}

function pointers(typed: string[]): number {
  return typed.filter(isMailboxPointer).length
}

function stops(typed: string[]): number {
  return typed.filter((data) => data === ESC).length
}

it('keeps one wake-up pointer while a working worker has not read the queued mail', async () => {
  const { db, dispatch, send, typed } = await setUp('codex')
  try {
    await send(false, 'First')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(typed().filter(isMailboxPointer)).toHaveLength(1)

    await send(false, 'Second')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(typed().filter(isMailboxPointer)).toHaveLength(1)

    const messages = db
      .getAllMessagesForHandle(`dispatch:${dispatch.id}`)
      .sort((left, right) => left.sequence - right.sequence)
    expect(messages.map(({ subject }) => subject)).toEqual(['First', 'Second'])
    expect(messages.filter(({ delivered_at }) => delivered_at !== null)).toHaveLength(1)

    db.markAsRead(
      messages.map(({ id }) => id),
      { kind: 'terminal', handle: TERMINAL_HANDLE }
    )
    await send(false, 'Third')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(typed().filter(isMailboxPointer)).toHaveLength(2)
  } finally {
    db.close()
  }
})

it('stages a wake-up when a running check has already claimed the earlier notice', async () => {
  const { db, dispatch, send, typed } = await setUp('codex')
  try {
    await send(false, 'First')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(typed().filter(isMailboxPointer)).toHaveLength(1)
    db.getOrCreateMailboxDelivery({
      runId: dispatch.run_id,
      mailboxHandle: `dispatch:${dispatch.id}`,
      consumerGeneration: dispatch.consumer_generation,
      consumerSource: 'dispatch'
    })
    await send(false, 'Second')
    await vi.advanceTimersByTimeAsync(5_000)
    expect(typed().filter(isMailboxPointer)).toHaveLength(2)
  } finally {
    db.close()
  }
})

it('wakes again when a full check batch leaves unread mail', async () => {
  const { db, dispatch, runtime, send, typed } = await setUp('codex')
  try {
    await send(false, 'First')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(pointers(typed())).toBe(1)

    for (let index = 0; index < ORCHESTRATION_DELIVERY_BATCH_LIMIT; index++) {
      await send(false, `Queued ${index}`)
    }
    await vi.advanceTimersByTimeAsync(1_000)
    expect(pointers(typed())).toBe(1)

    await call(
      'orchestration.check',
      { terminal: TERMINAL_HANDLE, terminalPaneKey: PANE_KEY },
      runtime
    )
    await vi.advanceTimersByTimeAsync(5_000)

    expect(pointers(typed())).toBe(2)
    const unread = db.getAllMessagesForHandle(`dispatch:${dispatch.id}`).filter(({ read }) => !read)
    expect(unread).toHaveLength(1)
  } finally {
    db.close()
  }
})

it('wakes the idle worker for mail its unread working-turn pointer held back', async () => {
  const { db, dispatch, send, title, typed } = await setUp('codex')
  try {
    await send(false, 'First')
    await vi.advanceTimersByTimeAsync(1_000)
    await send(false, 'Second')
    await vi.advanceTimersByTimeAsync(1_000)
    expect(pointers(typed())).toBe(1)

    await title(PTY_ID, 'idle')
    await vi.advanceTimersByTimeAsync(1_000)

    expect(pointers(typed())).toBe(2)
    expect(typed().at(-1)).toBe('\r')
    const mail = db.getAllMessagesForHandle(`dispatch:${dispatch.id}`)
    expect(mail.filter(({ read }) => !read)).toHaveLength(2)
  } finally {
    db.close()
  }
})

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

  it('saves and delivers mail to an agent with no Stop key', async () => {
    const { db, dispatch, title, send, typed } = await setUp('opencode')
    try {
      await expect(send(true)).resolves.toMatchObject({
        message: { id: expect.any(String) },
        interrupt: 'not available for this agent (delivered as normal mail)'
      })
      expect(db.getAllMessagesForHandle(`dispatch:${dispatch.id}`)).toMatchObject([
        { subject: 'Pivot', body: 'New plan.' }
      ])
      await title(PTY_ID, 'idle')
      await vi.advanceTimersByTimeAsync(1_000)
      expect(stops(typed())).toBe(0)
      expect(pointers(typed())).toBe(1)
    } finally {
      db.close()
    }
  })

  it('does one foreground probe when an idle title arrives just before the Stop tick', async () => {
    const { db, runtime, title, send, typed } = await setUp('codex')
    try {
      await send(true)
      await vi.advanceTimersByTimeAsync(499)
      expect(typed()).toEqual([ESC])

      const observed = Promise.withResolvers<'agent'>()
      const foreground = vi.spyOn(runtime, 'readLaunchedAgentForeground')
      foreground.mockReturnValueOnce(observed.promise)
      await title(PTY_ID, 'idle')
      expect(foreground).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(1)
      observed.resolve('agent')
      await vi.advanceTimersByTimeAsync(1_000)
      expect(foreground).toHaveBeenCalledTimes(1)
      expect(pointers(typed())).toBe(1)
    } finally {
      db.close()
    }
  })

  it('presses Stop once for a burst of 12 interrupts in one turn, then types one pointer for all', async () => {
    const { db, title, send, typed } = await setUp('codex')
    const reservationReads = vi.spyOn(db, 'hasPendingMailboxPointerForPty')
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

  it('types the mail as ordinary mail at the deadline when the turn ignores Stop, and never presses it again', async () => {
    const { db, send, typed } = await setUp('claude')
    try {
      await send(true)
      await vi.advanceTimersByTimeAsync(500)
      // The hold owns the retry: no ordinary recheck reads the mailbox while it stands.
      const mailboxReads = vi.spyOn(db, 'getPendingMailboxPointerMessages')
      await vi.advanceTimersByTimeAsync(9_000)
      expect(typed()).toEqual([ESC])
      expect(mailboxReads).not.toHaveBeenCalled()

      await vi.advanceTimersByTimeAsync(2_000)
      expect(pointers(typed())).toBe(1)
      await send(true, 'Again, same turn')
      await vi.advanceTimersByTimeAsync(2_000)
      expect(stops(typed())).toBe(1)
    } finally {
      db.close()
    }
  })

  it('releases at once when the Stop write is refused', async () => {
    const { db, send, typed } = await setUp('codex', {
      settle: (data) => (data === ESC ? writeRefused('provider_refused_write') : WRITE_ACCEPTED)
    })
    try {
      await send(true)
      await vi.advanceTimersByTimeAsync(1_500)
      expect(stops(typed())).toBe(1)
      expect(pointers(typed())).toBe(1)
    } finally {
      db.close()
    }
  })

  it.each([
    ['unverifiable', () => writeUnverifiable('provider_threw_after_handoff', true)],
    [
      'rejected',
      () => {
        throw new Error('transport lost')
      }
    ]
  ] as const)(
    'keeps the deadline after an %s Stop write and never retries it',
    async (_kind, ambiguous) => {
      const { db, send, typed } = await setUp('claude', {
        settle: async (data) => (data === ESC ? ambiguous() : WRITE_ACCEPTED)
      })
      try {
        await send(true)
        await vi.advanceTimersByTimeAsync(9_500)
        expect(typed()).toEqual([ESC])
        await vi.advanceTimersByTimeAsync(2_000)
        expect(stops(typed())).toBe(1)
        expect(pointers(typed())).toBe(1)
      } finally {
        db.close()
      }
    }
  )

  it('presses no Stop while an earlier pointer is still in flight in the turn', async () => {
    const { db, send, typed } = await setUp('codex')
    try {
      await send(false, 'Plain mail first')
      await vi.advanceTimersByTimeAsync(100)
      expect(pointers(typed())).toBe(1)
      await send(true)
      await vi.advanceTimersByTimeAsync(3_000)
      expect(stops(typed())).toBe(0)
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

  it('presses no Stop in a turn that resumed from a permission prompt, since earlier input may be queued', async () => {
    const { db, title, send, typed } = await setUp('codex')
    try {
      await title(PTY_ID, 'permission')
      await title(PTY_ID, 'working')
      await send(true)
      await vi.advanceTimersByTimeAsync(3_000)
      expect(stops(typed())).toBe(0)
      expect(pointers(typed())).toBe(1)
    } finally {
      db.close()
    }
  })

  it('presses no Stop and lists no sessions where the owner cannot observe the foreground', async () => {
    const { db, send, typed, listProcesses } = await setUp('claude', {
      foregroundObservation: false
    })
    try {
      await send(true)
      await vi.advanceTimersByTimeAsync(3_000)
      expect(stops(typed())).toBe(0)
      expect(pointers(typed())).toBe(1)
      expect(listProcesses).not.toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ targetOwnerOnly: true })
      )
    } finally {
      db.close()
    }
  })

  it('lets an explicit check read the mail while the hold stands', async () => {
    const { db, runtime, send, typed } = await setUp('codex')
    try {
      await send(true, 'Read me now')
      await vi.advanceTimersByTimeAsync(1_000)
      expect(typed()).toEqual([ESC])
      const checked = await call(
        'orchestration.check',
        { terminal: TERMINAL_HANDLE, terminalPaneKey: PANE_KEY },
        runtime
      )
      expect(JSON.stringify(checked)).toContain('Read me now')

      await vi.advanceTimersByTimeAsync(10_000)
      expect(pointers(typed())).toBe(0)
      expect(parkedMailboxes(runtime)).toBe(0)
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

  it.each([
    [
      'exits',
      (rig: Rig) =>
        rig.runtime.onPtyExit(PTY_ID, 0, INCARNATIONS[PTY_ID], { providerExitObserved: true })
    ],
    ['is pruned', (rig: Rig) => pruneRecord(rig.runtime, PTY_ID)]
  ] as const)(
    'retires the hold when the held terminal %s, and retries the mail through its current owner',
    async (_path, retire) => {
      const rig = await setUp('codex')
      try {
        await registerSecondPane(rig.runtime)
        await rig.title(SECOND_PTY_ID, 'idle')
        await rig.send(true)
        await vi.advanceTimersByTimeAsync(1_000)
        expect(rig.typed()).toEqual([ESC])

        // The worker moved on: its Dispatch now names the second terminal, so the exit doesn't end it.
        reattachDispatchConsumer(rig.db, {
          dispatchId: rig.dispatch.id,
          paneKey: SECOND_PANE_KEY,
          processIncarnation: 'mailbox-second-process'
        })
        sqliteFor(rig.db)
          .prepare('UPDATE dispatch_contexts SET assignee_handle = ? WHERE id = ?')
          .run(SECOND_TERMINAL_HANDLE, rig.dispatch.id)
        await retire(rig)
        await vi.advanceTimersByTimeAsync(5_000)
        expect(pointers(rig.typed(PTY_ID))).toBe(0)
        expect(pointers(rig.typed(SECOND_PTY_ID))).toBe(1)
      } finally {
        rig.db.close()
      }
    }
  )

  it('retries the mail through a later owner when the held terminal disconnects before it is pruned', async () => {
    const rig = await setUp('codex')
    try {
      await registerSecondPane(rig.runtime)
      await rig.title(SECOND_PTY_ID, 'idle')
      await rig.send(true)
      await vi.advanceTimersByTimeAsync(1_000)
      expect(rig.typed()).toEqual([ESC])

      // The disconnect ends the hold while no terminal owns the Dispatch's mail.
      disconnectRecord(rig.runtime, PTY_ID)
      await vi.advanceTimersByTimeAsync(1_000)
      reattachDispatchConsumer(rig.db, {
        dispatchId: rig.dispatch.id,
        paneKey: SECOND_PANE_KEY,
        processIncarnation: 'mailbox-second-process'
      })
      sqliteFor(rig.db)
        .prepare('UPDATE dispatch_contexts SET assignee_handle = ? WHERE id = ?')
        .run(SECOND_TERMINAL_HANDLE, rig.dispatch.id)
      pruneRecord(rig.runtime, PTY_ID)
      await vi.advanceTimersByTimeAsync(5_000)
      expect(pointers(rig.typed(PTY_ID))).toBe(0)
      expect(pointers(rig.typed(SECOND_PTY_ID))).toBe(1)
    } finally {
      rig.db.close()
    }
  })

  it("parks nothing behind the hold, and a second Run's refused mail reaches the ready terminal it rebinds to with no new edge", async () => {
    const rig = await setUp('codex')
    try {
      await registerSecondPane(rig.runtime)
      await rig.title(SECOND_PTY_ID, 'idle')
      const second = rig.db.createRun({
        objective: 'Second Run',
        coordinatorHandle: TERMINAL_HANDLE,
        coordinatorPaneKey: PANE_KEY
      })
      rig.db.createRun({
        objective: 'Current Run',
        coordinatorHandle: TERMINAL_HANDLE,
        coordinatorPaneKey: PANE_KEY
      })
      await rig.send(true)
      await vi.advanceTimersByTimeAsync(500)
      expect(rig.typed()).toEqual([ESC])

      rig.db.insertMessage({
        runId: second.id,
        from: 'term_second_worker',
        to: `run:${second.id}`,
        subject: 'Second status',
        type: 'status'
      })
      rig.runtime.notifyMessageArrived(`run:${second.id}`, 'status')
      await vi.advanceTimersByTimeAsync(1_000)
      expect(pointers(rig.typed())).toBe(0)
      // The hold only delays typing: no retry state is left behind it.
      expect(parkedMailboxes(rig.runtime)).toBe(0)
      rig.db.bindRun({
        runId: second.id,
        coordinatorHandle: SECOND_TERMINAL_HANDLE,
        coordinatorPaneKey: SECOND_PANE_KEY
      })
      await vi.advanceTimersByTimeAsync(5_000)
      expect(pointers(rig.typed(SECOND_PTY_ID))).toBe(1)
    } finally {
      rig.db.close()
    }
  })

  it('presses no Stop when a hook-only turn replaces the one it was armed in during the foreground read', async () => {
    const hookRows: AgentStatusIpcPayload[] = []
    const rig = await setUp('codex', { hookRows })
    let finishRead = () => {}
    const read = rig.runtime.readLaunchedAgentForeground.bind(rig.runtime)
    // Only the Stop's own read waits; ordinary delivery's later probes answer at once.
    vi.spyOn(rig.runtime, 'readLaunchedAgentForeground').mockImplementationOnce(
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

  it('antigravity: presses Esc once mid-turn via live OSC 7501 without hooks, holds pointer, then delivers on idle', async () => {
    const { db, runtime, send, typed } = await setUp('antigravity')
    try {
      runtime.onPtyData(PTY_ID, `\x1b]7501;state=working:app=antigravity\x07${AGY_BUSY_SCREEN}`, 1)
      await runtime.serializeMainTerminalBuffer(PTY_ID)
      await vi.advanceTimersByTimeAsync(1_000)

      await expect(send(true)).resolves.toMatchObject({ interrupt: 'stop requested' })
      await vi.advanceTimersByTimeAsync(2_000)
      expect(typed()).toEqual([ESC])

      runtime.onPtyData(PTY_ID, `\x1b]7501;state=idle:app=antigravity\x07${AGY_IDLE_SCREEN}`, 2)
      await runtime.serializeMainTerminalBuffer(PTY_ID)
      await vi.advanceTimersByTimeAsync(3_000)
      expect(stops(typed())).toBe(1)
      expect(pointers(typed())).toBe(1)
      expect(typed().at(-1)).toBe('\r')
    } finally {
      db.close()
    }
  })

  it.each([
    [
      'title-only working without OSC 7501 or hook',
      `\x1b]0;agy working on auth\x07${AGY_BUSY_SCREEN}`,
      (): AgentStatusIpcPayload[] => []
    ],
    [
      'idle composer even under OSC 7501 working',
      `\x1b]7501;state=working:app=antigravity\x07${AGY_IDLE_SCREEN}`,
      (): AgentStatusIpcPayload[] => []
    ],
    [
      'explicit OSC 7501 blocked overriding a stale working hook row',
      `\x1b]7501;state=blocked:kind=question:app=antigravity\x07${AGY_BUSY_SCREEN}`,
      (): AgentStatusIpcPayload[] => [agyHookRow('working', Date.now(), Date.now())]
    ]
  ] as const)('antigravity: presses no Esc on %s', async (_label, stream, makeHooks) => {
    const hookRows: AgentStatusIpcPayload[] = []
    const { db, runtime, send, typed } = await setUp('antigravity', { hookRows })
    try {
      await vi.advanceTimersByTimeAsync(1_000)
      hookRows.push(...makeHooks())
      runtime.onPtyData(PTY_ID, stream, 1)
      await runtime.serializeMainTerminalBuffer(PTY_ID)
      await vi.advanceTimersByTimeAsync(1_000)

      await expect(send(true)).resolves.toMatchObject({
        interrupt: 'not available for this agent (delivered as normal mail)'
      })
      await vi.advanceTimersByTimeAsync(3_000)
      expect(stops(typed())).toBe(0)
    } finally {
      db.close()
    }
  })

  it('antigravity: aborts without Esc if an ask_question menu paints during the foreground read', async () => {
    const { db, runtime, send, typed } = await setUp('antigravity')
    const read = runtime.readLaunchedAgentForeground.bind(runtime)
    let finishRead = () => {}
    vi.spyOn(runtime, 'readLaunchedAgentForeground').mockImplementationOnce(
      (...args) =>
        new Promise((resolve) => {
          finishRead = () => resolve(read(...args))
        })
    )
    try {
      runtime.onPtyData(PTY_ID, `\x1b]7501;state=working:app=antigravity\x07${AGY_BUSY_SCREEN}`, 1)
      await runtime.serializeMainTerminalBuffer(PTY_ID)
      await vi.advanceTimersByTimeAsync(1_000)

      await expect(send(true)).resolves.toMatchObject({ interrupt: 'stop requested' })
      runtime.onPtyData(PTY_ID, AGY_QUESTION_MENU, 2)
      finishRead()
      await vi.advanceTimersByTimeAsync(1_000)
      expect(stops(typed())).toBe(0)
    } finally {
      db.close()
    }
  })

  it('antigravity: arms across 1-chunk lag, re-checks foreground after catch-up, and unspends on abort', async () => {
    const { db, runtime, send, typed } = await setUp('antigravity')
    const read = runtime.readLaunchedAgentForeground.bind(runtime)
    const origWaiter = runtime.hasMessageWaiterFor.bind(runtime)
    let seq = 1
    let exactProbe = 0
    vi.spyOn(runtime, 'hasMessageWaiterFor').mockImplementation((mailbox, type) => {
      // Queue a repaint synchronously right before arming so headless lags by 1 chunk.
      runtime.onPtyData(PTY_ID, '\x1b[s\x1b[1;1H\x1b[u', ++seq)
      return origWaiter(mailbox, type)
    })
    vi.spyOn(runtime, 'readLaunchedAgentForeground').mockImplementation(
      async (ptyId, agent, exact) => {
        if (!exact) {
          return read(ptyId, agent)
        }
        exactProbe += 1
        if (exactProbe === 1 || exactProbe === 3) {
          const result = await read(ptyId, agent, exact)
          // Queue a repaint so catchUpTrustedScreen must wait and re-check foreground.
          runtime.onPtyData(PTY_ID, '\x1b[s\x1b[1;1H\x1b[u', ++seq)
          return result
        }
        // Second exact probe runs after catchUpTrustedScreen; a child taking foreground aborts without Esc.
        return exactProbe === 2 ? 'unknown' : read(ptyId, agent, exact)
      }
    )
    try {
      runtime.onPtyData(
        PTY_ID,
        `\x1b]7501;state=working:app=antigravity\x07${AGY_BUSY_SCREEN}`,
        seq
      )
      await runtime.serializeMainTerminalBuffer(PTY_ID)
      await vi.advanceTimersByTimeAsync(1_000)

      await expect(send(true)).resolves.toMatchObject({ interrupt: 'stop requested' })
      await vi.advanceTimersByTimeAsync(1_000)
      expect(stops(typed())).toBe(0)

      await expect(send(true, 'Retry after child exits')).resolves.toMatchObject({
        interrupt: 'stop requested'
      })
      await vi.advanceTimersByTimeAsync(1_000)
      expect(stops(typed())).toBe(1)
    } finally {
      db.close()
    }
  })

  it('antigravity: presses Esc once on a hook-only working turn without OSC 7501 and delivers once the hook finishes', async () => {
    const hookRows: AgentStatusIpcPayload[] = []
    const { db, runtime, send, typed } = await setUp('antigravity', { hookRows })
    try {
      await vi.advanceTimersByTimeAsync(1_000)
      hookRows.push(agyHookRow('working', Date.now(), Date.now()))
      runtime.onPtyData(PTY_ID, AGY_BUSY_SCREEN, 1)
      await runtime.serializeMainTerminalBuffer(PTY_ID)
      await vi.advanceTimersByTimeAsync(1_000)

      await expect(send(true)).resolves.toMatchObject({ interrupt: 'stop requested' })
      await vi.advanceTimersByTimeAsync(2_000)
      expect(typed()).toEqual([ESC])

      hookRows.splice(0, hookRows.length, agyHookRow('done', Date.now()))
      runtime.onPtyData(PTY_ID, AGY_IDLE_SCREEN, 2)
      await runtime.serializeMainTerminalBuffer(PTY_ID)
      await vi.advanceTimersByTimeAsync(4_000)
      expect(stops(typed())).toBe(1)
      expect(pointers(typed())).toBe(1)
      expect(typed().at(-1)).toBe('\r')
    } finally {
      db.close()
    }
  })

  it('antigravity: hook-only mode refuses Esc when turnStartedAt is missing or predates mid-turn input', async () => {
    const hookRows: AgentStatusIpcPayload[] = []
    const { db, runtime, send, typed } = await setUp('antigravity', { hookRows })
    try {
      const turnStartedAt = Date.now()
      runtime.onPtyData(PTY_ID, AGY_BUSY_SCREEN, 1)
      await runtime.serializeMainTerminalBuffer(PTY_ID)
      await vi.advanceTimersByTimeAsync(500)
      runtime.terminalRunFacts.recordInput(PTY_ID, 'driving', 'queued')
      await vi.advanceTimersByTimeAsync(30_000)
      const resumedAt = Date.now()
      hookRows.splice(0, hookRows.length, agyHookRow('working', resumedAt))
      await expect(send(true)).resolves.toMatchObject({
        interrupt: 'not available for this agent (delivered as normal mail)'
      })
      hookRows.splice(0, hookRows.length, agyHookRow('working', resumedAt, turnStartedAt))
      await expect(send(true)).resolves.toMatchObject({
        interrupt: 'not available for this agent (delivered as normal mail)'
      })
      await vi.advanceTimersByTimeAsync(2_000)
      expect(stops(typed())).toBe(0)
    } finally {
      db.close()
    }
  })
})
