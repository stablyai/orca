// Perf contract: restored mail after a restart started one delivery pass per owed mailbox at once, so a
// fleet's recovery admitted every pass together (#52857).

import { afterEach, expect, it, vi } from 'vitest'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { OrchestrationDb } from '../../db/orchestration-db'
import { currentRunCoordinatorOrcaSessionId } from '../../db/runs/run-coordinator-orca-session'
import {
  offerMailToAnyAgent,
  offerRestoredMailOnlyToRunningAgent,
  restoredMailNeedsRunningAgent
} from '../structured-pointer/restored-mail-admission'
import { OrchestrationStructuredMailboxPointerDelivery } from '../structured-pointer/structured-mailbox-pointer-delivery'
import {
  RESTORED_MAIL_BATCH,
  RESTORED_MAIL_MAX_CHECKS,
  RESTORED_MAIL_MAX_IN_FLIGHT,
  RESTORED_MAIL_TICK_MS,
  RestoredMailRedrive,
  type RestoredChatAgent
} from './restored-mail-redrive'

const openDbs = new Set<OrchestrationDb>()
const restoredHandles = new Set<string>()

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
  vi.doUnmock('../../../../native-chat/agent-session-wire/host/structured-agent-session-registry')
  vi.resetModules()
  for (const handle of restoredHandles) {
    offerMailToAnyAgent(handle)
  }
  restoredHandles.clear()
  for (const db of openDbs) {
    db.close()
  }
  openDbs.clear()
})

function recover(mailboxes: number, agent: (handle: string, asked: number) => RestoredChatAgent) {
  const asked = new Map<string, number>()
  const delivered: string[] = []
  let busiestTick = 0
  let tick = 0
  const redrive = new RestoredMailRedrive({
    agent: (handle) => {
      const count = (asked.get(handle) ?? 0) + 1
      asked.set(handle, count)
      return agent(handle, count)
    },
    deliver: (handle) => {
      delivered.push(handle)
      tick++
      busiestTick = Math.max(busiestTick, tick)
    },
    stopped: () => false,
    now: () => Date.now()
  })
  redrive.start(Array.from({ length: mailboxes }, (_, index) => `dispatch:${index}`))
  let timers = 0
  for (let step = 0; step < 10_000 && vi.getTimerCount() > 0; step++) {
    timers = Math.max(timers, vi.getTimerCount())
    tick = 0
    vi.advanceTimersToNextTimer()
  }
  return { delivered, busiestTick, timers, pending: redrive.pending, asked }
}

it('offers restored mail a few mailboxes per tick from one timer, at 100 and 1,000 mailboxes', () => {
  vi.useFakeTimers()
  for (const mailboxes of [100, 1_000]) {
    const run = recover(mailboxes, () => 'running')
    expect(run.delivered).toHaveLength(mailboxes)
    expect(run.busiestTick).toBeLessThanOrEqual(RESTORED_MAIL_BATCH)
    expect(run.timers).toBe(1)
    expect(run.pending).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
  }
  expect(RESTORED_MAIL_TICK_MS).toBeGreaterThan(0)
})

// Perf contract (#81273): a database opened after the chat host queues every Run and Dispatch mailbox, so
// ones a terminal owns, ahead of a running chat's, held that chat's mail back 0.5 s per eight.
it('does not make a running chat wait behind mailboxes no chat owns, and bounds the checks per tick', () => {
  vi.useFakeTimers()
  for (const [terminalOwned, ticks] of [
    [99, 1],
    [1_000, 4]
  ] as const) {
    const deliveredAtTick: number[] = []
    let tick = 0
    let checks = 0
    let busiestTick = 0
    const redrive = new RestoredMailRedrive({
      agent: (handle) => {
        busiestTick = Math.max(busiestTick, ++checks)
        return handle === 'run:chat' ? 'running' : 'none'
      },
      deliver: () => {
        deliveredAtTick.push(tick)
      },
      stopped: () => false,
      now: () => Date.now()
    })
    redrive.start([...Array.from({ length: terminalOwned }, (_, i) => `run:${i}`), 'run:chat'])
    while (vi.getTimerCount() > 0) {
      tick++
      checks = 0
      vi.advanceTimersToNextTimer()
    }
    expect(deliveredAtTick).toEqual([ticks])
    expect(busiestTick).toBeLessThanOrEqual(RESTORED_MAIL_MAX_CHECKS)
    expect(redrive.pending).toBe(0)
  }
})

it('asks an unreconciled chat a few times, then drops it without delivering; a chat with no agent gets none', () => {
  vi.useFakeTimers()
  const run = recover(3, (handle, asked) =>
    handle === 'dispatch:0'
      ? asked < 3
        ? 'unknown'
        : 'running'
      : handle === 'dispatch:1'
        ? 'unknown'
        : 'none'
  )
  expect(run.delivered).toEqual(['dispatch:0'])
  expect(run.asked.get('dispatch:1')).toBe(4)
  expect(run.asked.get('dispatch:2')).toBe(1)
  expect(run.pending).toBe(0)
  expect(vi.getTimerCount()).toBe(0)
})

it('bounds unfinished deliveries while reads are stalled and drains every mailbox once released, at 100 and 1,000 mailboxes', async () => {
  vi.useFakeTimers()
  for (const mailboxes of [100, 1_000]) {
    const delivered: string[] = []
    const held: (() => void)[] = []
    let peakInFlight = 0
    const redrive = new RestoredMailRedrive({
      agent: () => 'running',
      deliver: (handle) => {
        delivered.push(handle)
        return new Promise<void>((resolve) => {
          held.push(resolve)
          peakInFlight = Math.max(peakInFlight, held.length)
        })
      },
      stopped: () => false,
      now: () => Date.now()
    })
    redrive.start(Array.from({ length: mailboxes }, (_, index) => `dispatch:${index}`))
    // Advance well past the whole recovery schedule while deliveries stay unresolved.
    await vi.advanceTimersByTimeAsync(120_000)
    expect(delivered).toHaveLength(RESTORED_MAIL_MAX_IN_FLIGHT)
    expect(redrive.active).toBe(RESTORED_MAIL_MAX_IN_FLIGHT)
    expect(peakInFlight).toBe(RESTORED_MAIL_MAX_IN_FLIGHT)
    expect(vi.getTimerCount()).toBe(0)

    // Release stalled deliveries in waves until the full backlog finishes.
    for (let step = 0; step < 10_000 && (held.length > 0 || vi.getTimerCount() > 0); step++) {
      const wave = held.splice(0)
      for (const release of wave) {
        release()
      }
      await Promise.resolve()
      await Promise.resolve()
      if (vi.getTimerCount() > 0) {
        await vi.advanceTimersToNextTimerAsync()
      }
      expect(redrive.active).toBeLessThanOrEqual(RESTORED_MAIL_MAX_IN_FLIGHT)
    }
    expect(delivered).toHaveLength(mailboxes)
    expect(peakInFlight).toBeLessThanOrEqual(RESTORED_MAIL_MAX_IN_FLIGHT)
    expect(redrive.active).toBe(0)
    expect(redrive.pending).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
  }
})

it('withdraws queued recovery work on shutdown even while in-flight deliveries later settle', async () => {
  vi.useFakeTimers()
  let isStopped = false
  const delivered: string[] = []
  const held: (() => void)[] = []
  const redrive = new RestoredMailRedrive({
    agent: () => 'running',
    deliver: (handle) => {
      delivered.push(handle)
      return new Promise<void>((resolve) => {
        held.push(resolve)
      })
    },
    stopped: () => isStopped,
    now: () => Date.now()
  })
  redrive.start(Array.from({ length: 100 }, (_, index) => `dispatch:${index}`))
  await vi.advanceTimersToNextTimerAsync()
  expect(delivered).toHaveLength(RESTORED_MAIL_MAX_IN_FLIGHT)

  isStopped = true
  redrive.stop()
  for (const release of held.splice(0)) {
    release()
  }
  await vi.advanceTimersByTimeAsync(120_000)
  expect(delivered).toHaveLength(RESTORED_MAIL_MAX_IN_FLIGHT)
  expect(redrive.active).toBe(0)
  expect(redrive.pending).toBe(0)
  expect(vi.getTimerCount()).toBe(0)
})

it('stops production recovery on host shutdown with zero target resolutions or rearms, at 100 and 1,000 mailboxes', async () => {
  const registryPath =
    '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
  for (const mailboxes of [100, 1_000]) {
    vi.useRealTimers()
    vi.resetModules()
    let hostInstalled = true
    vi.doMock(registryPath, () => ({
      getStructuredAgentSessionHost: () =>
        hostInstalled
          ? {
              agentRunning: () => true,
              deps: { store: { getRecord: () => undefined } }
            }
          : null
    }))
    const { markHostShuttingDown } = await import('../../../../startup/quit/host-shutdown-state')
    const { createRuntimeRestoredMailRedrive } = await import('./restored-mail-redrive')
    vi.useFakeTimers()

    let resolutions = 0
    const delivered: string[] = []
    const held: (() => void)[] = []
    const redrive = createRuntimeRestoredMailRedrive({
      hasDb: () => true,
      closedForQuit: () => false,
      resolveTarget: (handle) => {
        resolutions++
        return { sessionId: handle }
      },
      deliver: (handle) => {
        delivered.push(handle)
        return new Promise<void>((resolve) => {
          held.push(resolve)
        })
      },
      now: () => Date.now()
    })

    redrive.start(Array.from({ length: mailboxes }, (_, index) => `dispatch:${index}`))
    await vi.advanceTimersToNextTimerAsync()
    expect(delivered).toHaveLength(RESTORED_MAIL_MAX_IN_FLIGHT)
    expect(resolutions).toBe(RESTORED_MAIL_MAX_IN_FLIGHT)

    // Production host shutdown commits and removes the structured chat host.
    markHostShuttingDown()
    hostInstalled = false
    for (const release of held.splice(0)) {
      release()
    }
    await vi.advanceTimersByTimeAsync(120_000)
    // Late admission after shutdown is also refused without resolving any target.
    redrive.start(['dispatch:late'])
    await vi.advanceTimersByTimeAsync(120_000)

    expect(delivered).toHaveLength(RESTORED_MAIL_MAX_IN_FLIGHT)
    expect(resolutions).toBe(RESTORED_MAIL_MAX_IN_FLIGHT)
    expect(redrive.active).toBe(0)
    expect(redrive.pending).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
  }
})

// Perf contract (#54340): catching probe exceptions without yielding or tripping a circuit breaker
// let a persistent database outage block eight consecutive probes per tick and traverse the whole backlog.
it('bounds failed probes per tick and across a persistent outage at 1,000 and 10,000 mailboxes', () => {
  vi.useFakeTimers()
  vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  for (const mailboxes of [1_000, 10_000]) {
    let totalFailedProbes = 0
    let tickFailedProbes = 0
    let maxFailedProbesPerTick = 0
    const redrive = new RestoredMailRedrive({
      agent: () => {
        totalFailedProbes++
        tickFailedProbes++
        maxFailedProbesPerTick = Math.max(maxFailedProbesPerTick, tickFailedProbes)
        throw new Error('SQLITE_BUSY: database is locked')
      },
      deliver: () => undefined,
      stopped: () => false,
      now: () => Date.now()
    })
    redrive.start(Array.from({ length: mailboxes }, (_, index) => `dispatch:${index}`))
    let timerFirings = 0
    for (let step = 0; step < 10_000 && vi.getTimerCount() > 0; step++) {
      timerFirings++
      tickFailedProbes = 0
      vi.advanceTimersToNextTimer()
    }
    expect(maxFailedProbesPerTick).toBe(1)
    expect(totalFailedProbes).toBe(3)
    expect(timerFirings).toBe(3)
    expect(redrive.pending).toBe(0)
    expect(redrive.active).toBe(0)
    expect(vi.getTimerCount()).toBe(0)
  }

  // Control: fewer than three consecutive faults yield and still drain every remaining healthy mailbox.
  const delivered: string[] = []
  let tickFaults = 0
  let maxTickFaults = 0
  const healthyCount = 20
  const control = new RestoredMailRedrive({
    agent: (handle) => {
      if (handle === 'dispatch:bad-0' || handle === 'dispatch:bad-1') {
        tickFaults++
        maxTickFaults = Math.max(maxTickFaults, tickFaults)
        throw new Error('isolated probe fault')
      }
      return 'running'
    },
    deliver: (handle) => {
      delivered.push(handle)
    },
    stopped: () => false,
    now: () => Date.now()
  })
  control.start([
    'dispatch:bad-0',
    'dispatch:bad-1',
    ...Array.from({ length: healthyCount }, (_, index) => `dispatch:ok-${index}`)
  ])
  for (let step = 0; step < 100 && vi.getTimerCount() > 0; step++) {
    tickFaults = 0
    vi.advanceTimersToNextTimer()
  }
  expect(maxTickFaults).toBe(1)
  expect(delivered).toHaveLength(healthyCount)
  expect(control.pending).toBe(0)
  expect(vi.getTimerCount()).toBe(0)
})

// Perf contract (#62573): when an ordinary startup repoint already owns a mailbox's delivery pass,
// coalescing restored-mail redrive onto it must hold the redrive slot until the pass and rerun settle.
it('bounds concurrent restored coordinator wakes when an ordinary startup repoint already owns the mailbox pass', async () => {
  const db = new OrchestrationDb(':memory:')
  openDbs.add(db)

  const mailboxCount = 16
  const handles: string[] = []
  for (let i = 0; i < mailboxCount; i++) {
    const suffix = i.toString(16).padStart(12, '0')
    const sessionId = testOrcaSessionId(`7b0c4c55-1f7e-4c55-9d43-${suffix}`)
    const run = db.createRun({
      objective: `coordinator-${i}`,
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: sessionId
    })
    const mailbox = `run:${run.id}`
    const message = db.insertMessage({
      runId: run.id,
      from: `worker-${i}`,
      to: mailbox,
      subject: 'Update',
      body: `Queued before restart ${i}`
    })
    db.reserveStructuredMailSend({
      mailbox_handle: mailbox,
      message_id: message.id,
      session_id: sessionId,
      operation_id: `op-${i}`,
      minted_at_ms: 1_000 + i
    })
    handles.push(mailbox)
    restoredHandles.add(mailbox)
  }

  const pendingReads: (() => void)[] = []
  let holdReads = true
  const woken = new Set<string>()
  const activeWakes: { mailbox: string; release: () => void }[] = []
  let peakActiveWakes = 0

  const delivery = new OrchestrationStructuredMailboxPointerDelivery({
    getDb: () => db,
    getMessageWaiters: () => undefined,
    resolveStructuredTarget: (handle) => {
      const run = handle.startsWith('run:') ? db.getRun(handle.slice(4)) : null
      const owner = run ? currentRunCoordinatorOrcaSessionId(run) : null
      return owner ? { sessionId: owner, dispatchId: null } : null
    },
    getCliCommand: () => 'orca',
    senderSnapshot: () => ({ name: 'Worker', agent: null }),
    host: {
      send: async () => ({ kind: 'queued' }),
      observe: async () => ({ kind: 'waiting' }),
      observeMail: async (attempt) => {
        if (holdReads) {
          await new Promise<void>((resolve) => {
            pendingReads.push(resolve)
          })
        }
        return {
          epoch: 'e1',
          state: woken.has(attempt.mailbox_handle) ? { kind: 'accepted' } : { kind: 'waiting' },
          body: null,
          withdrawal: 'unknown'
        }
      },
      wakeQueue: async (_sessionId, mailboxHandle) => {
        if (!mailboxHandle || !restoredMailNeedsRunningAgent(mailboxHandle)) {
          return
        }
        if (woken.has(mailboxHandle)) {
          return
        }
        woken.add(mailboxHandle)
        await new Promise<void>((resolve) => {
          const entry = {
            mailbox: mailboxHandle,
            release: () => {
              const index = activeWakes.indexOf(entry)
              if (index !== -1) {
                activeWakes.splice(index, 1)
              }
              resolve()
            }
          }
          activeWakes.push(entry)
          peakActiveWakes = Math.max(peakActiveWakes, activeWakes.length)
        })
      },
      withdraw: async () => ({ kind: 'waiting' }),
      currentFence: () => 1,
      watchJournal: () => () => {}
    }
  })

  // Ordinary startup repoint already owns every mailbox's pass while journal reads are still open.
  vi.useFakeTimers()
  for (const handle of handles) {
    offerMailToAnyAgent(handle)
    delivery.deliverForHandle(handle)
  }
  await Promise.resolve()
  expect(pendingReads).toHaveLength(16)

  const offered: string[] = []
  const redrive = new RestoredMailRedrive({
    agent: () => 'running',
    deliver: (handle) => {
      offered.push(handle)
      offerRestoredMailOnlyToRunningAgent(handle)
      return delivery.deliverRestoredForHandle(handle)
    },
    stopped: () => false,
    now: () => Date.now()
  })

  redrive.start(handles)
  // Advance past the entire schedule while ordinary passes are still blocked on journal reads.
  await vi.advanceTimersByTimeAsync(120_000)
  expect(offered).toHaveLength(8)
  expect(redrive.active).toBe(8)
  expect(vi.getTimerCount()).toBe(0)

  // Release the journal reads: only the first wave of 8 should lift their restart holds and wake.
  holdReads = false
  for (const release of pendingReads.splice(0)) {
    release()
  }
  await vi.advanceTimersByTimeAsync(120_000)
  expect(activeWakes).toHaveLength(8)
  expect(peakActiveWakes).toBe(8)
  expect(redrive.active).toBe(8)

  // Release wave 1: its reruns settle, slots free, and wave 2 is admitted under the same cap.
  for (const wake of activeWakes.splice(0)) {
    wake.release()
  }
  await vi.advanceTimersByTimeAsync(120_000)
  expect(activeWakes).toHaveLength(8)
  expect(peakActiveWakes).toBe(8)
  expect(redrive.active).toBe(8)

  // Release wave 2: all 16 coordinator mailboxes finish cleanly with no timers or active slots left.
  for (const wake of activeWakes.splice(0)) {
    wake.release()
  }
  await vi.advanceTimersByTimeAsync(120_000)
  expect(woken.size).toBe(16)
  expect(peakActiveWakes).toBe(8)
  expect(redrive.active).toBe(0)
  expect(redrive.pending).toBe(0)
  expect(vi.getTimerCount()).toBe(0)
})
