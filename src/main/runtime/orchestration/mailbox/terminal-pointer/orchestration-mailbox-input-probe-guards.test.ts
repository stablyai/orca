import { rmSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createBoundRun,
  insertDirectRunMessage,
  pointerCount,
  PTY_ID,
  TERMINAL_HANDLE,
  temporaryDirectories
} from './orchestration-mailbox-notification-test-harness'
import { agentHookServer } from '../../../../agent-hooks/server/agent-hook-server'
import type { RestoredAgentStatus } from '../../../../agent-hooks/server/restored-agent-status'
import {
  WRITE_ACCEPTED,
  writeRefused,
  writeUnverifiable,
  type WriteSettlement
} from '../../../../../shared/terminal/pty/lifecycle/pty-write-settlement'
import { getQuestionTaker } from '../../db/messages/mail-taker'
import { PARKED_MAIL_PROBE_DELAYS_MS } from '../../../terminal/wait/parked-mail-probe'
import {
  doneRow,
  livePaneWithStaleStatus,
  probeInternals
} from './orchestration-mailbox-input-probe.test-fixture'

describe('parked mail input probe guards', () => {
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

  it('restores the adopted idle when a pending write settles unverifiably after exhaustion', async () => {
    const { db, runtime } = await livePaneWithStaleStatus(() => [doneRow()])
    const pty = probeInternals(runtime).ptysById.get(PTY_ID)!
    let settleWrite: (value: WriteSettlement) => void = () => {}
    runtime.setPtyController({
      write: () => true,
      writeWithSettlement: () =>
        new Promise<WriteSettlement>((resolve) => {
          settleWrite = resolve
        }),
      kill: () => true,
      getForegroundProcess: async () => 'claude',
      requestRepaint: async () => true
    })
    const run = createBoundRun(db, 'Ambiguous write Run')
    db.insertMessage({
      from: 'term_worker',
      to: `run:${run.id}`,
      runId: run.id,
      subject: 'While the pointer write is unverifiable',
      type: 'status',
      deliveryContract: 'current_delivery'
    })
    runtime.deliverPendingMessagesForHandle(`run:${run.id}`)
    await vi.advanceTimersByTimeAsync(
      1_000 + PARKED_MAIL_PROBE_DELAYS_MS.reduce((sum, delay) => sum + delay, 0)
    )

    expect(pty.lastAgentStatus).toBe('idle')
    settleWrite(writeUnverifiable('transport_settlement_lost', true))
    await vi.advanceTimersByTimeAsync(10)

    expect(pty.lastAgentStatus).toBe('permission')
    db.close()
  })

  it('keeps retrying a routed mailbox when its delivery probe was pending', async () => {
    const { db, runtime } = await livePaneWithStaleStatus(() => [doneRow()])
    const internals = probeInternals(runtime)
    const pty = internals.ptysById.get(PTY_ID)!
    let releaseShellProbe: () => void = () => {}
    const shellProbe = new Promise<boolean>((resolve) => {
      releaseShellProbe = () => resolve(false)
    })
    internals.mailForegroundShellProbe = () => ({
      incarnationId: 'routed-pending-probe',
      read: () => shellProbe
    })
    const settlement = vi.fn(async () => writeRefused('provider_refused_write'))
    runtime.setPtyController({
      write: () => true,
      writeWithSettlement: settlement,
      kill: () => true,
      getForegroundProcess: async () => 'claude',
      requestRepaint: async () => true
    })
    const run = createBoundRun(db, 'Routed pending probe Run')
    insertDirectRunMessage(db, run.id, 'Routed while its probe is pending')
    runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
    await vi.advanceTimersByTimeAsync(PARKED_MAIL_PROBE_DELAYS_MS[0])
    expect(pty.lastAgentStatus).toBe('idle')
    releaseShellProbe()
    await vi.advanceTimersByTimeAsync(10)
    expect(settlement).toHaveBeenCalledTimes(1)
    expect(pty.lastAgentStatus).toBe('permission')
    await vi.advanceTimersByTimeAsync(PARKED_MAIL_PROBE_DELAYS_MS[1])
    await vi.advanceTimersByTimeAsync(100)

    expect(settlement.mock.calls.length).toBeGreaterThan(1)
    db.close()
  })

  it('does not adopt a live PostCompact done row whose turn end is carried', async () => {
    const { db, runtime, write } = await livePaneWithStaleStatus(() => [
      {
        ...doneRow(),
        sessionBoundary: true,
        hookEventName: 'PostCompact',
        turnEndedAt: Date.now(),
        turnEndCarried: true
      }
    ])
    const pty = probeInternals(runtime).ptysById.get(PTY_ID)!
    const run = createBoundRun(db, 'Carried compact Run')
    insertDirectRunMessage(db, run.id, 'While a compact restates a carried end')
    runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
    await vi.advanceTimersByTimeAsync(
      1_000 + PARKED_MAIL_PROBE_DELAYS_MS.reduce((sum, delay) => sum + delay, 0)
    )

    expect(pointerCount(write)).toBe(0)
    expect(pty.lastAgentStatus).toBe('permission')
    db.close()
  })

  it('re-checks a blocked prompt that arrived during the restored-status await', async () => {
    const { db, runtime, write } = await livePaneWithStaleStatus(() => [])
    const pty = probeInternals(runtime).ptysById.get(PTY_ID)!
    let resolveRestored: (value: RestoredAgentStatus | null) => void = () => {}
    vi.spyOn(agentHookServer, 'readRestoredAgentStatus').mockReturnValue(
      new Promise<RestoredAgentStatus | null>((resolve) => {
        resolveRestored = resolve
      })
    )
    const run = createBoundRun(db, 'Prompt during await Run')
    insertDirectRunMessage(db, run.id, 'While a prompt appears during the await')
    runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
    await vi.advanceTimersByTimeAsync(PARKED_MAIL_PROBE_DELAYS_MS[0])
    runtime.onPtyData(PTY_ID, '\r\n  Permission required\r\n  Allow once  Reject\r\n', 4)
    resolveRestored({
      state: 'done',
      agentType: 'claude',
      turnEndedAt: Date.now(),
      mainAgent: { state: 'done', stateStartedAt: Date.now() }
    })
    await vi.advanceTimersByTimeAsync(10)

    expect(pty.lastAgentStatus).toBe('permission')
    expect(pointerCount(write)).toBe(0)
    db.close()
  })

  it('releases the stored idle on a retry whose redelivery is held', async () => {
    const { db, runtime } = await livePaneWithStaleStatus(() => [doneRow()])
    const internals = probeInternals(runtime)
    const pty = internals.ptysById.get(PTY_ID)!
    let releaseShellProbe: () => void = () => {}
    const shellProbe = new Promise<boolean>((resolve) => {
      releaseShellProbe = () => resolve(false)
    })
    internals.mailForegroundShellProbe = () => ({
      incarnationId: 'hold-probe',
      read: () => shellProbe
    })
    runtime.setPtyController({
      write: () => true,
      writeWithSettlement: async () => writeRefused('provider_refused_write'),
      kill: () => true,
      getForegroundProcess: async () => 'claude',
      requestRepaint: async () => true
    })
    const run = createBoundRun(db, 'Held retry Run')
    db.insertMessage({
      from: 'term_worker',
      to: `run:${run.id}`,
      runId: run.id,
      subject: 'While a hold refuses redelivery',
      type: 'status',
      deliveryContract: 'current_delivery'
    })
    runtime.deliverPendingMessagesForHandle(`run:${run.id}`)
    await vi.advanceTimersByTimeAsync(PARKED_MAIL_PROBE_DELAYS_MS[0])
    releaseShellProbe()
    // Keep a keystroke hold alive across rechecks so the held redelivery never writes.
    for (let elapsed = 0; elapsed < PARKED_MAIL_PROBE_DELAYS_MS[1] + 500; elapsed += 500) {
      internals.terminalRunFacts.lastTypedInputAtByPtyId.set(PTY_ID, Date.now())
      await vi.advanceTimersByTimeAsync(500)
    }

    expect(pty.lastAgentStatus).toBe('permission')
    db.close()
  })

  it('does not adopt a restored rest when the PTY is rebound to a successor during the await', async () => {
    const { db, runtime, write } = await livePaneWithStaleStatus(() => [])
    const pty = probeInternals(runtime).ptysById.get(PTY_ID)!
    let resolveRestored: (value: RestoredAgentStatus | null) => void = () => {}
    vi.spyOn(agentHookServer, 'readRestoredAgentStatus').mockReturnValue(
      new Promise<RestoredAgentStatus | null>((resolve) => {
        resolveRestored = resolve
      })
    )
    const run = createBoundRun(db, 'Rebound during await Run')
    insertDirectRunMessage(db, run.id, 'While a successor takes the PTY')
    runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
    await vi.advanceTimersByTimeAsync(PARKED_MAIL_PROBE_DELAYS_MS[0])
    // An in-place rebind keeps the record and lifecycle generation but runs another process.
    pty.incarnationId = 'successor-incarnation'
    resolveRestored({
      state: 'done',
      agentType: 'claude',
      turnEndedAt: Date.now(),
      mainAgent: { state: 'done', stateStartedAt: Date.now() }
    })
    await vi.advanceTimersByTimeAsync(10)

    expect(pty.lastAgentStatus).toBe('permission')
    expect(pointerCount(write)).toBe(0)
    db.close()
  })

  it('keeps retrying a direct message after routing it into the Run mailbox', async () => {
    const { db, runtime } = await livePaneWithStaleStatus(() => [doneRow()])
    const pty = probeInternals(runtime).ptysById.get(PTY_ID)!
    const settlement = vi.fn(async () => writeRefused('provider_refused_write'))
    runtime.setPtyController({
      write: () => true,
      writeWithSettlement: settlement,
      kill: () => true,
      getForegroundProcess: async () => 'claude',
      requestRepaint: async () => true
    })
    const run = createBoundRun(db, 'Routed retry Run')
    insertDirectRunMessage(db, run.id, 'Routed before a refused write')
    runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
    await vi.advanceTimersByTimeAsync(PARKED_MAIL_PROBE_DELAYS_MS[0])
    await vi.advanceTimersByTimeAsync(10)

    expect(settlement).toHaveBeenCalledTimes(1)
    expect(pty.lastAgentStatus).toBe('permission')
    // The refused mail still waits in the Run mailbox: the next attempt retries it instead of stopping.
    await vi.advanceTimersByTimeAsync(PARKED_MAIL_PROBE_DELAYS_MS[1] - 500)
    await vi.advanceTimersByTimeAsync(500)

    expect(settlement.mock.calls.length).toBeGreaterThan(1)
    db.close()
  })

  it('keeps the adopted idle while a routed delivery probe is pending on an empty direct inbox', async () => {
    const { db, runtime } = await livePaneWithStaleStatus(() => [doneRow()])
    const internals = probeInternals(runtime)
    const pty = internals.ptysById.get(PTY_ID)!
    let releaseShellProbe: () => void = () => {}
    const shellProbe = new Promise<boolean>((resolve) => {
      releaseShellProbe = () => resolve(false)
    })
    internals.mailForegroundShellProbe = () => ({
      incarnationId: 'pending-probe',
      read: () => shellProbe
    })
    runtime.setPtyController({
      write: () => true,
      writeWithSettlement: async () => writeRefused('provider_refused_write'),
      kill: () => true,
      getForegroundProcess: async () => 'claude',
      requestRepaint: async () => true
    })
    const run = createBoundRun(db, 'Pending routed probe Run')
    insertDirectRunMessage(db, run.id, 'Routed while the probe is pending')
    runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
    await vi.advanceTimersByTimeAsync(PARKED_MAIL_PROBE_DELAYS_MS[0])
    expect(pty.lastAgentStatus).toBe('idle')
    await vi.advanceTimersByTimeAsync(PARKED_MAIL_PROBE_DELAYS_MS[1])

    expect(pty.lastAgentStatus).toBe('idle')
    releaseShellProbe()
    await vi.advanceTimersByTimeAsync(10)
    db.close()
  })

  it('does not adopt the restored rest when the foreground agent changes during the await', async () => {
    const { db, runtime, write } = await livePaneWithStaleStatus(() => [])
    const pty = probeInternals(runtime).ptysById.get(PTY_ID)!
    let resolveRestored: (value: RestoredAgentStatus | null) => void = () => {}
    vi.spyOn(agentHookServer, 'readRestoredAgentStatus').mockReturnValue(
      new Promise<RestoredAgentStatus | null>((resolve) => {
        resolveRestored = resolve
      })
    )
    const run = createBoundRun(db, 'Agent switch during await Run')
    insertDirectRunMessage(db, run.id, 'While the pane switches agent')
    runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
    await vi.advanceTimersByTimeAsync(PARKED_MAIL_PROBE_DELAYS_MS[0])
    pty.launchAgent = 'codex'
    resolveRestored({
      state: 'done',
      agentType: 'claude',
      turnEndedAt: Date.now(),
      mainAgent: { state: 'done', stateStartedAt: Date.now() }
    })
    await vi.advanceTimersByTimeAsync(10)

    expect(pty.lastAgentStatus).toBe('permission')
    expect(pointerCount(write)).toBe(0)
    db.close()
  })

  it('gives a mailbox armed during the final probe attempt its own retry budget', async () => {
    const { db, runtime } = await livePaneWithStaleStatus(() => [])
    let deferNextRead = false
    let resolveRead: () => void = () => {}
    vi.spyOn(agentHookServer, 'readRestoredAgentStatus').mockImplementation(() => {
      if (deferNextRead) {
        deferNextRead = false
        return new Promise<RestoredAgentStatus | null>((resolve) => {
          resolveRead = () => resolve(null)
        })
      }
      return Promise.resolve(null)
    })
    const deliver = vi.spyOn(runtime, 'deliverPendingMessagesForHandle')
    const runA = createBoundRun(db, 'Run A')
    const runB = createBoundRun(db, 'Run B')
    for (const run of [runA, runB]) {
      db.insertMessage({
        from: 'term_worker',
        to: `run:${run.id}`,
        runId: run.id,
        subject: 'Probed mailbox',
        type: 'status',
        deliveryContract: 'current_delivery'
      })
    }
    runtime.deliverPendingMessagesForHandle(`run:${runA.id}`)
    await vi.advanceTimersByTimeAsync(PARKED_MAIL_PROBE_DELAYS_MS[0])
    await vi.advanceTimersByTimeAsync(PARKED_MAIL_PROBE_DELAYS_MS[1])
    await vi.advanceTimersByTimeAsync(PARKED_MAIL_PROBE_DELAYS_MS[2])
    deferNextRead = true
    await vi.advanceTimersByTimeAsync(PARKED_MAIL_PROBE_DELAYS_MS[3])
    runtime.deliverPendingMessagesForHandle(`run:${runB.id}`)
    deliver.mockClear()
    resolveRead()
    await vi.advanceTimersByTimeAsync(PARKED_MAIL_PROBE_DELAYS_MS[0] + 500)

    expect(deliver.mock.calls.some(([handle]) => handle === `run:${runB.id}`)).toBe(true)
    db.close()
  })

  it('does not settle a message whose Enter the provider refuses', async () => {
    const { db, runtime } = await livePaneWithStaleStatus(() => [doneRow()])
    const settlement = vi.fn(async (_ptyId: string, data: string) =>
      data === '\r' ? writeRefused('provider_refused_write') : WRITE_ACCEPTED
    )
    runtime.setPtyController({
      write: () => true,
      writeWithSettlement: settlement,
      kill: () => true,
      getForegroundProcess: async () => 'claude',
      requestRepaint: async () => true
    })
    const run = createBoundRun(db, 'Refused Enter Run')
    const question = db.insertMessage({
      from: 'term_worker',
      to: `run:${run.id}`,
      runId: run.id,
      subject: 'A question whose Enter is refused',
      type: 'question',
      deliveryContract: 'current_delivery'
    })
    runtime.deliverPendingMessagesForHandle(`run:${run.id}`)
    await vi.advanceTimersByTimeAsync(PARKED_MAIL_PROBE_DELAYS_MS[0])
    await vi.advanceTimersByTimeAsync(10_000)

    expect(settlement.mock.calls.some(([, data]) => data === '\r')).toBe(true)
    expect(db.getMessageById(question.id)?.delivered_at).toBeFalsy()
    expect(getQuestionTaker(db, question.id)).toBeNull()
    db.close()
  })

  it('restores a replacement leaf object when the pointer write is refused', async () => {
    const { db, runtime } = await livePaneWithStaleStatus(() => [doneRow()])
    const internals = probeInternals(runtime)
    const pty = internals.ptysById.get(PTY_ID)!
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
    const leavesBefore = internals
      .getLeavesForPty(PTY_ID)
      .map((leaf) => [leaf.leafId, leaf.lastAgentStatus, leaf.lastAgentStatusObservedLive])
    const run = createBoundRun(db, 'Replaced leaf Run')
    insertDirectRunMessage(db, run.id, 'While the leaf is replaced')
    runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
    await vi.advanceTimersByTimeAsync(PARKED_MAIL_PROBE_DELAYS_MS[0])
    await vi.advanceTimersByTimeAsync(10)
    const adoptedLeaf = internals.getLeavesForPty(PTY_ID)[0]!
    internals.leavesByPtyId.set(
      PTY_ID,
      internals.getLeavesForPty(PTY_ID).map((leaf) => ({ ...leaf }))
    )
    expect(internals.getLeavesForPty(PTY_ID)[0]).not.toBe(adoptedLeaf)
    settleRefusal(writeRefused('provider_refused_write'))
    await vi.advanceTimersByTimeAsync(10)

    expect(pty.lastAgentStatus).toBe('permission')
    expect(
      internals
        .getLeavesForPty(PTY_ID)
        .map((leaf) => [leaf.leafId, leaf.lastAgentStatus, leaf.lastAgentStatusObservedLive])
    ).toEqual(leavesBefore)
    db.close()
  })

  it('keeps the adopted idle while a routed delivery probe is pending', async () => {
    const { db, runtime } = await livePaneWithStaleStatus(() => [doneRow()])
    const pty = probeInternals(runtime).ptysById.get(PTY_ID)!
    let settleRefusal: (value: WriteSettlement) => void = () => {}
    let releaseShellProbe: () => void = () => {}
    const shellProbe = new Promise<boolean>((resolve) => {
      releaseShellProbe = () => resolve(false)
    })
    probeInternals(runtime).mailForegroundShellProbe = () => ({
      incarnationId: 'routed-probe',
      read: () => shellProbe
    })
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
    const run = createBoundRun(db, 'Routed probe Run')
    const message = insertDirectRunMessage(db, run.id, 'Routed through a pending probe')
    runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
    await vi.advanceTimersByTimeAsync(PARKED_MAIL_PROBE_DELAYS_MS[0])
    releaseShellProbe()
    await vi.advanceTimersByTimeAsync(10)
    settleRefusal(writeRefused('provider_refused_write'))
    await vi.advanceTimersByTimeAsync(10)

    expect(pty.lastAgentStatus).toBe('permission')
    expect(db.getMessageById(message.id)?.delivered_at).toBeFalsy()
    db.close()
  })

  it('still refuses when the retained output shows a blocked prompt', async () => {
    const { db, runtime, write } = await livePaneWithStaleStatus(() => [doneRow()])
    runtime.onPtyData(PTY_ID, '\r\n  Permission required\r\n  Allow once  Reject\r\n', 3)
    await runtime.serializeMainTerminalBuffer(PTY_ID)
    const run = createBoundRun(db, 'Blocked Run')
    const message = insertDirectRunMessage(db, run.id, 'While a prompt is open')
    runtime.deliverPendingMessagesForHandle(TERMINAL_HANDLE)
    await vi.advanceTimersByTimeAsync(
      1_000 + PARKED_MAIL_PROBE_DELAYS_MS.reduce((a, b) => a + b, 0)
    )

    expect(pointerCount(write)).toBe(0)
    expect(db.getMessageById(message.id)?.delivered_at).toBeFalsy()
    db.close()
  })
})
