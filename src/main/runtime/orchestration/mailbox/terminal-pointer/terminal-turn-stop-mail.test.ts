import { rmSync } from 'node:fs'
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
  codex: { working: '⠋ Codex', idle: 'Codex done' }
}

type Agent = keyof typeof TITLES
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
  settle?: (data: string) => WriteSettlement | Promise<WriteSettlement>
) {
  const { runtime } = await createRuntime(db, { launchAgent: agent })
  const writes: { ptyId: string; data: string }[] = []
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
    getForegroundProcess: async () => agent,
    supportsForegroundObservation: () => true,
    inspectProcess: async (ptyId) => ({
      foregroundProcess: agent,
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
        processName: agent
      }
    })
  })
  const paneKeyOf = runtime.getTerminalPaneKey.bind(runtime)
  vi.spyOn(runtime, 'getTerminalPaneKey').mockImplementation((handle) =>
    handle === COORDINATOR ? COORDINATOR_PANE : paneKeyOf(handle)
  )
  await runtime.listTerminals()
  const title = async (ptyId: string, state: 'working' | 'idle') => {
    runtime.onPtyData(ptyId, `\x1b]0;${TITLES[agent][state]}\x07`, 1)
    await runtime.serializeMainTerminalBuffer(ptyId)
  }
  const typed = (ptyId = PTY_ID) =>
    writes.filter((write) => write.ptyId === ptyId).map((write) => write.data)
  await title(PTY_ID, 'working')
  return { runtime, title, typed }
}

/** One Claude or Codex worker terminal mid-turn on a Dispatch of the coordinator's Run. */
async function setUp(
  agent: Agent,
  options: {
    settle?: (data: string) => WriteSettlement | Promise<WriteSettlement>
    staleDispatchProcess?: boolean
  } = {}
) {
  vi.useFakeTimers()
  const db = createDatabase('orca-turn-stop-')
  const started = await startRuntime(agent, db, options.settle)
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
        expect(JSON.stringify(receipt)).toContain('Stop requested')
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
    try {
      for (let i = 0; i < 12; i += 1) {
        await send(true, `Pivot ${i}`)
      }
      await vi.advanceTimersByTimeAsync(2_000)
      expect(typed()).toEqual([ESC])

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
      await vi.advanceTimersByTimeAsync(9_500)
      expect(typed()).toEqual([ESC])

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
})
