import { rmSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createBoundRun,
  insertDirectRunMessage,
  pointerCount,
  PTY_ID,
  registerSecondPane,
  SECOND_PANE_KEY,
  SECOND_TERMINAL_HANDLE,
  sqliteFor,
  TERMINAL_HANDLE,
  temporaryDirectories
} from './orchestration-mailbox-notification-test-harness'
import { agentHookServer } from '../../../../agent-hooks/server/agent-hook-server'
import type { RestoredAgentStatus } from '../../../../agent-hooks/server/restored-agent-status'
import {
  writeRefused,
  type WriteSettlement
} from '../../../../../shared/terminal/pty/lifecycle/pty-write-settlement'
import { PARKED_MAIL_PROBE_DELAYS_MS } from '../../../terminal/wait/parked-mail-probe'
import {
  doneRow,
  livePaneWithStaleStatus,
  probeInternals
} from './orchestration-mailbox-input-probe.test-fixture'

describe('parked mail input probe', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    for (const directory of temporaryDirectories.splice(0)) {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('delivers once a fresh main-agent rest report proves the pane idle', async () => {
    const { db, runtime, write } = await livePaneWithStaleStatus(() => [doneRow()])
    const deliver = vi.spyOn(runtime, 'deliverPendingMessagesForHandle')
    const run = createBoundRun(db, 'Probe Run')
    const message = insertDirectRunMessage(db, run.id, 'While the terminal sat idle')
    runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
    expect(pointerCount(write)).toBe(0)

    await vi.advanceTimersByTimeAsync(PARKED_MAIL_PROBE_DELAYS_MS[0])
    await vi.advanceTimersByTimeAsync(10_000)

    expect(pointerCount(write)).toBe(1)
    expect(db.getMessageById(message.id)?.delivered_at).toEqual(expect.any(String))
    const successInternals = probeInternals(runtime)
    expect(successInternals.ptysById.get(PTY_ID)?.lastAgentStatus).toBe('idle')
    expect(
      successInternals.getLeavesForPty(PTY_ID).every((leaf) => leaf.lastAgentStatus === 'idle')
    ).toBe(true)
    // Delivered-but-unread mail must stop the chain instead of burning the remaining probes.
    const attempts = deliver.mock.calls.length
    await vi.advanceTimersByTimeAsync(600_000)
    expect(deliver.mock.calls.length).toBe(attempts)
    db.close()
  })

  it('adopts the lead rest, not a child-folded working status', async () => {
    const now = Date.now()
    const childRow = {
      ...doneRow(),
      state: 'working' as const,
      mainAgent: { state: 'done' as const, stateStartedAt: now }
    }
    const { db, runtime, write } = await livePaneWithStaleStatus(() => [childRow])
    const internals = probeInternals(runtime)
    const pty = internals.ptysById.get(PTY_ID)!
    const before = internals.agentPromptLifecycleByPtyId.get(PTY_ID)?.workingSequence ?? 0
    const run = createBoundRun(db, 'Child work Run')
    const message = insertDirectRunMessage(db, run.id, 'While a child works')
    runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
    await vi.advanceTimersByTimeAsync(PARKED_MAIL_PROBE_DELAYS_MS[0])
    await vi.advanceTimersByTimeAsync(10_000)

    expect(pointerCount(write)).toBe(1)
    expect(internals.agentPromptLifecycleByPtyId.get(PTY_ID)?.workingSequence ?? 0).toBe(before)
    expect(pty.lastAgentStatusWorkingStartedAtEpochMs ?? null).toBeNull()
    expect(db.getMessageById(message.id)?.delivered_at).toEqual(expect.any(String))
    db.close()
  })

  it('stops probing after the bound and leaves the mail for check', async () => {
    const { db, runtime, write, reads } = await livePaneWithStaleStatus(() => [])
    const run = createBoundRun(db, 'Bound Run')
    const message = insertDirectRunMessage(db, run.id, 'Nothing will change')
    runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
    await vi.advanceTimersByTimeAsync(
      1_000 + PARKED_MAIL_PROBE_DELAYS_MS.reduce((a, b) => a + b, 0)
    )

    expect(pointerCount(write)).toBe(0)
    const probes = reads.mock.calls.length
    expect(probes).toBeGreaterThan(0)
    await vi.advanceTimersByTimeAsync(600_000)
    expect(reads.mock.calls.length).toBe(probes)
    expect(db.getMessageById(message.id)?.delivered_at).toBeFalsy()
    db.close()
  })

  it('retries every mailbox waiting on the same terminal', async () => {
    // A coordinator of several Runs: each mailbox's arrival must keep its own probe target.
    const { db, runtime } = await livePaneWithStaleStatus(() => [doneRow()])
    const runA = createBoundRun(db, 'Run A')
    const runB = createBoundRun(db, 'Run B')
    const msgA = db.insertMessage({
      from: 'term_sender',
      to: `run:${runA.id}`,
      runId: runA.id,
      subject: 'For Run A',
      type: 'status'
    })
    const msgB = db.insertMessage({
      from: 'term_sender',
      to: `run:${runB.id}`,
      runId: runB.id,
      subject: 'For Run B',
      type: 'status'
    })
    runtime.deliverPendingMessagesForHandle(`run:${runA.id}`)
    runtime.deliverPendingMessagesForHandle(`run:${runB.id}`)
    await vi.advanceTimersByTimeAsync(PARKED_MAIL_PROBE_DELAYS_MS[0])
    await vi.advanceTimersByTimeAsync(10_000)

    expect(db.getMessageById(msgA.id)?.delivered_at).toEqual(expect.any(String))
    expect(db.getMessageById(msgB.id)?.delivered_at).toEqual(expect.any(String))
    db.close()
  })

  it('keeps a target alive for mail holding a pointer reservation', async () => {
    const { db, runtime } = await livePaneWithStaleStatus(() => [doneRow()])
    const deliver = vi.spyOn(runtime, 'deliverPendingMessagesForHandle')
    const run = createBoundRun(db, 'Reserved Run')
    const message = insertDirectRunMessage(db, run.id, 'Interrupted write')
    runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
    sqliteFor(db)
      .prepare('UPDATE messages SET pointer_enter_pending = 1 WHERE id = ?')
      .run(message.id)
    deliver.mockClear()

    await vi.advanceTimersByTimeAsync(PARKED_MAIL_PROBE_DELAYS_MS[0])

    expect(deliver).toHaveBeenCalled()
    db.close()
  })

  it('does not route direct mail away from the direct handle', async () => {
    const { db, runtime } = await livePaneWithStaleStatus(() => [doneRow()])
    const run = createBoundRun(db, 'Bound Run')
    const message = insertDirectRunMessage(db, run.id, 'Direct while bound')
    runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
    await vi.advanceTimersByTimeAsync(PARKED_MAIL_PROBE_DELAYS_MS[0])
    await vi.advanceTimersByTimeAsync(10_000)

    expect(db.getMessageById(message.id)?.delivered_at).toEqual(expect.any(String))
    db.close()
  })

  it('restores the shared status when delivery is held', async () => {
    const { db, runtime } = await livePaneWithStaleStatus(() => [doneRow()])
    const internals = probeInternals(runtime)
    const pty = internals.ptysById.get(PTY_ID)!
    pty.permissionWaitHookedAfterEpochMs = 123
    const leavesBefore = internals.getLeavesForPty(PTY_ID).map((leaf) => leaf.lastAgentStatus)
    const run = createBoundRun(db, 'Draft Run')
    const message = insertDirectRunMessage(db, run.id, 'While a draft sits')
    runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
    // A keystroke hold at probe time refuses delivery; the adopted idle must be rolled back.
    await vi.advanceTimersByTimeAsync(PARKED_MAIL_PROBE_DELAYS_MS[0] - 100)
    probeInternals(runtime).terminalRunFacts.lastTypedInputAtByPtyId.set(PTY_ID, Date.now())
    await vi.advanceTimersByTimeAsync(100)

    expect(pty.lastAgentStatus).toBe('permission')
    expect(pty.permissionWaitHookedAfterEpochMs).toBe(123)
    expect(internals.getLeavesForPty(PTY_ID).map((leaf) => leaf.lastAgentStatus)).toEqual(
      leavesBefore
    )
    expect(db.getMessageById(message.id)?.delivered_at).toBeFalsy()
    db.close()
  })

  it('does not adopt a rest on a pane whose run moved to another coordinator', async () => {
    const { db, runtime } = await livePaneWithStaleStatus(() => [doneRow()])
    const run = createBoundRun(db, 'Moved Run')
    db.insertMessage({
      from: 'term_sender',
      to: `run:${run.id}`,
      runId: run.id,
      subject: 'Moved mail',
      type: 'status'
    })
    runtime.deliverPendingMessagesForHandle(`run:${run.id}`)
    await registerSecondPane(runtime)
    db.bindRun({
      runId: run.id,
      coordinatorHandle: SECOND_TERMINAL_HANDLE,
      coordinatorPaneKey: SECOND_PANE_KEY
    })
    const pty = probeInternals(runtime).ptysById.get(PTY_ID)!

    await vi.advanceTimersByTimeAsync(PARKED_MAIL_PROBE_DELAYS_MS[0])

    expect(pty.lastAgentStatus).toBe('permission')
    db.close()
  })

  it('adopts a hydrated rest the live reader cannot see', async () => {
    // A reattached pane's saved row is not a live observation; the probe falls back to the restored report.
    const { db, runtime, write } = await livePaneWithStaleStatus(() => [])
    vi.spyOn(agentHookServer, 'readRestoredAgentStatus').mockResolvedValue({
      state: 'done',
      agentType: 'claude',
      turnEndedAt: Date.now(),
      mainAgent: { state: 'done', stateStartedAt: Date.now() }
    })
    const run = createBoundRun(db, 'Hydrated Run')
    const message = insertDirectRunMessage(db, run.id, 'While a hydrated rest waits')
    runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
    await vi.advanceTimersByTimeAsync(PARKED_MAIL_PROBE_DELAYS_MS[0])
    await vi.advanceTimersByTimeAsync(10_000)

    expect(pointerCount(write)).toBe(1)
    expect(db.getMessageById(message.id)?.delivered_at).toEqual(expect.any(String))
    db.close()
  })

  it('restores the adopted status when the pointer write is refused', async () => {
    const { db, runtime } = await livePaneWithStaleStatus(() => [doneRow()])
    const pty = probeInternals(runtime).ptysById.get(PTY_ID)!
    runtime.setPtyController({
      write: () => true,
      writeWithSettlement: async () => writeRefused('provider_refused_write'),
      kill: () => true,
      getForegroundProcess: async () => 'claude',
      requestRepaint: async () => true
    })
    const run = createBoundRun(db, 'Refused Run')
    const message = insertDirectRunMessage(db, run.id, 'Refused pointer write')
    runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
    await vi.advanceTimersByTimeAsync(PARKED_MAIL_PROBE_DELAYS_MS[0])
    await vi.advanceTimersByTimeAsync(10_000)

    expect(pty.lastAgentStatus).toBe('permission')
    expect(db.getMessageById(message.id)?.delivered_at).toBeFalsy()
    db.close()
  })

  it('does not adopt a rest older than the provider generation', async () => {
    // A same-PTY provider reset raises the floor; a row from the predecessor must not be adopted.
    const predecessor = doneRow()
    const { db, runtime, write } = await livePaneWithStaleStatus(() => [predecessor])
    const internals = probeInternals(runtime)
    internals.agentPromptExplicitStatusFloorByPtyId.set(PTY_ID, predecessor.receivedAt + 1)
    const run = createBoundRun(db, 'Generation Run')
    const message = insertDirectRunMessage(db, run.id, 'After a provider reset')
    runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
    await vi.advanceTimersByTimeAsync(
      10_000 + PARKED_MAIL_PROBE_DELAYS_MS.reduce((sum, delay) => sum + delay, 0)
    )

    expect(pointerCount(write)).toBe(0)
    expect(db.getMessageById(message.id)?.delivered_at).toBeFalsy()
    db.close()
  })

  it('does not adopt the restored rest when a live status arrives during its await', async () => {
    const { db, runtime } = await livePaneWithStaleStatus(() => [])
    const pty = probeInternals(runtime).ptysById.get(PTY_ID)!
    let resolveRestored: (value: RestoredAgentStatus | null) => void = () => {}
    vi.spyOn(agentHookServer, 'readRestoredAgentStatus').mockReturnValue(
      new Promise<RestoredAgentStatus | null>((resolve) => {
        resolveRestored = resolve
      })
    )
    const run = createBoundRun(db, 'Status during await Run')
    insertDirectRunMessage(db, run.id, 'While the agent starts working during the await')
    runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
    await vi.advanceTimersByTimeAsync(PARKED_MAIL_PROBE_DELAYS_MS[0])
    runtime.onPtyData(PTY_ID, '\x1b]7501;state=working:app=claude\x07', 4)
    resolveRestored({
      state: 'done',
      agentType: 'claude',
      turnEndedAt: Date.now(),
      mainAgent: { state: 'done', stateStartedAt: Date.now() }
    })
    await vi.advanceTimersByTimeAsync(10)

    expect(pty.lastAgentStatus).toBe('working')
    db.close()
  })

  it('does not adopt a restored done row with no completed-turn timestamp', async () => {
    const { db, runtime, write } = await livePaneWithStaleStatus(() => [])
    const pty = probeInternals(runtime).ptysById.get(PTY_ID)!
    vi.spyOn(agentHookServer, 'readRestoredAgentStatus').mockResolvedValue({
      state: 'done',
      agentType: 'claude',
      mainAgent: { state: 'done', stateStartedAt: Date.now() }
    })
    const run = createBoundRun(db, 'Legacy rest Run')
    insertDirectRunMessage(db, run.id, 'While a legacy rest waits')
    runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
    await vi.advanceTimersByTimeAsync(
      10_000 + PARKED_MAIL_PROBE_DELAYS_MS.reduce((sum, delay) => sum + delay, 0)
    )

    expect(pointerCount(write)).toBe(0)
    expect(pty.lastAgentStatus).toBe('permission')
    db.close()
  })

  it('keeps a newer live idle observation when a pending pointer write is refused', async () => {
    const { db, runtime } = await livePaneWithStaleStatus(() => [doneRow()])
    const pty = probeInternals(runtime).ptysById.get(PTY_ID)!
    let settleRefusal: (value: WriteSettlement) => void = () => {}
    runtime.setPtyController({
      write: () => true,
      writeWithSettlement: () =>
        new Promise<WriteSettlement>((resolve) => {
          settleRefusal = resolve
        }),
      kill: () => true,
      getForegroundProcess: async () => 'claude',
      requestRepaint: async () => true
    })
    const run = createBoundRun(db, 'Newer idle Run')
    insertDirectRunMessage(db, run.id, 'Refused after a newer idle title')
    runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
    await vi.advanceTimersByTimeAsync(PARKED_MAIL_PROBE_DELAYS_MS[0])
    await vi.advanceTimersByTimeAsync(10)
    const observedBefore = pty.lastAgentStatusObservationSequence ?? null
    runtime.onPtyData(PTY_ID, '\x1b]7501;state=idle:app=claude\x07', 4)
    expect(pty.lastAgentStatusObservationSequence).not.toBe(observedBefore)
    settleRefusal(writeRefused('provider_refused_write'))
    await vi.advanceTimersByTimeAsync(10)

    expect(pty.lastAgentStatus).toBe('idle')
    db.close()
  })

  it('restores the adopted idle when the delivery probe reports a shell', async () => {
    const { db, runtime } = await livePaneWithStaleStatus(() => [doneRow()])
    const pty = probeInternals(runtime).ptysById.get(PTY_ID)!
    runtime.setPtyController({
      write: () => true,
      writeWithSettlement: async () => writeRefused('provider_refused_write'),
      kill: () => true,
      getForegroundProcess: async () => 'claude',
      requestRepaint: async () => true,
      supportsForegroundObservation: () => true,
      inspectProcess: async () => ({
        foregroundProcess: 'zsh',
        hasChildProcesses: false,
        foregroundObservation: {
          ptyId: PTY_ID,
          ptyIncarnationId: 'mailbox-incarnation',
          authorityGeneration: 'gen-1',
          observationEpoch: 1,
          capturedAgeMs: 0,
          verdict: 'observed',
          source: 'pty-master',
          foregroundKind: 'shell',
          processName: 'zsh'
        }
      })
    })
    const run = createBoundRun(db, 'Shell probe Run')
    insertDirectRunMessage(db, run.id, 'While a shell owns the pane')
    runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
    await vi.advanceTimersByTimeAsync(PARKED_MAIL_PROBE_DELAYS_MS[0])
    await vi.advanceTimersByTimeAsync(10)

    expect(pty.lastAgentStatus).toBe('permission')
    db.close()
  })

  it('restores the adopted idle when the liveness probe proves the PTY absent', async () => {
    const { db, runtime } = await livePaneWithStaleStatus(() => [doneRow()])
    const pty = probeInternals(runtime).ptysById.get(PTY_ID)!
    runtime.setPtyController({
      write: () => true,
      writeWithSettlement: async () => writeRefused('provider_refused_write'),
      kill: () => true,
      getForegroundProcess: async () => 'claude',
      requestRepaint: async () => true,
      probePtyLiveness: async () => false
    })
    const run = createBoundRun(db, 'Absent pty Run')
    insertDirectRunMessage(db, run.id, 'While the PTY is proven gone')
    runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
    await vi.advanceTimersByTimeAsync(PARKED_MAIL_PROBE_DELAYS_MS[0])
    await vi.advanceTimersByTimeAsync(10)

    expect(pty.lastAgentStatus).toBe('permission')
    db.close()
  })

  it('keeps the adopted idle when the probe schedule ends with a write in flight', async () => {
    const { db, runtime } = await livePaneWithStaleStatus(() => [doneRow()])
    const pty = probeInternals(runtime).ptysById.get(PTY_ID)!
    let settleRefusal: (value: WriteSettlement) => void = () => {}
    runtime.setPtyController({
      write: () => true,
      writeWithSettlement: () =>
        new Promise<WriteSettlement>((resolve) => {
          settleRefusal = resolve
        }),
      kill: () => true,
      getForegroundProcess: async () => 'claude',
      requestRepaint: async () => true
    })
    const run = createBoundRun(db, 'Exhausted write Run')
    db.insertMessage({
      from: 'term_worker',
      to: `run:${run.id}`,
      runId: run.id,
      subject: 'While the pointer write stays pending',
      type: 'status',
      deliveryContract: 'current_delivery'
    })
    runtime.deliverPendingMessagesForHandle(`run:${run.id}`)
    await vi.advanceTimersByTimeAsync(
      1_000 + PARKED_MAIL_PROBE_DELAYS_MS.reduce((sum, delay) => sum + delay, 0)
    )

    expect(pty.lastAgentStatus).toBe('idle')
    settleRefusal(writeRefused('provider_refused_write'))
    await vi.advanceTimersByTimeAsync(10)
    expect(pty.lastAgentStatus).toBe('permission')
    db.close()
  })

  it('does not adopt a live session-boundary done row', async () => {
    const { db, runtime, write } = await livePaneWithStaleStatus(() => [
      { ...doneRow(), sessionBoundary: true, hookEventName: 'SessionStart' }
    ])
    const pty = probeInternals(runtime).ptysById.get(PTY_ID)!
    const run = createBoundRun(db, 'Session boundary Run')
    insertDirectRunMessage(db, run.id, 'While a session starts')
    runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
    await vi.advanceTimersByTimeAsync(
      1_000 + PARKED_MAIL_PROBE_DELAYS_MS.reduce((sum, delay) => sum + delay, 0)
    )

    expect(pointerCount(write)).toBe(0)
    expect(pty.lastAgentStatus).toBe('permission')
    db.close()
  })

  it('adopts a live manual PostCompact done row that completed its turn', async () => {
    const { db, runtime, write } = await livePaneWithStaleStatus(() => [
      {
        ...doneRow(),
        sessionBoundary: true,
        hookEventName: 'PostCompact',
        turnEndedAt: Date.now()
      }
    ])
    const run = createBoundRun(db, 'PostCompact Run')
    const message = insertDirectRunMessage(db, run.id, 'After a manual compact')
    runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
    await vi.advanceTimersByTimeAsync(PARKED_MAIL_PROBE_DELAYS_MS[0])
    await vi.advanceTimersByTimeAsync(10_000)

    expect(pointerCount(write)).toBe(1)
    expect(db.getMessageById(message.id)?.delivered_at).toEqual(expect.any(String))
    db.close()
  })
})
