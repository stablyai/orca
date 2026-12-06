import { afterEach, expect, it } from 'vitest'
import { agentSessionRecordRestValid } from '../../../../../shared/agent-session/lifecycle/leases/agent-session-rested-at'
import { HOST_TEST_SESSION as SESSION } from './structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  type QueuedMessageTestRig
} from './structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'

// PR 2: an open Dispatch that has seen no activity for twice the idle window stops holding the agent.

const WINDOW_MS = 30 * 60_000
const START = 1_800_000_000_000

let rig: QueuedMessageTestRig | undefined
afterEach(async () => rig?.dispose())

type Hold = 'none' | 'holds' | 'lapsable'

/** A worker's running agent, quiet since `START`, whose open Dispatch holds it as `hold` says. */
async function quietWorker(options: { hold?: Hold; onHoldRead?: (read: number) => void } = {}) {
  const clock = { now: START }
  const setting: { idleMs: number | null } = { idleMs: WINDOW_MS }
  let reads = 0
  rig = await createQueuedMessageTestRig({
    restartable: true,
    now: () => clock.now,
    // Ticks run only when a case asks.
    idleSweep: { intervalMs: 24 * 60 * 60_000, idleMs: () => setting.idleMs },
    hostDeps: {
      openDispatchHold: () => {
        options.onHoldRead?.(++reads)
        return options.hold ?? 'lapsable'
      }
    }
  })
  const { host, store } = rig
  const session = () => host.collaboratorsForTests().sessions.get(SESSION)
  await eventually(() => expect(session()?.child?.phase).toBe('ready'))
  host.collaboratorsForTests().sessions.touch(SESSION)
  return {
    host,
    store,
    clock,
    setting,
    session,
    sweepAt: async (elapsedMs: number) => {
      clock.now = START + elapsedMs
      await host.collaboratorsForTests().lifetime.idleSweep.tick()
    },
    lastActivityAt: () => host.collaboratorsForTests().sessions.lastActivityAt(SESSION)
  }
}

it('stops a quiet agent its stuck Dispatch held once twice the idle window passes, and rests it', async () => {
  const worker = await quietWorker()
  // Past the idle window, inside the Dispatch hold: kept, and its quiet clock is not renewed.
  await worker.sweepAt(1.5 * WINDOW_MS)
  expect(worker.session()?.child?.phase).toBe('ready')
  expect(worker.lastActivityAt()).toBe(START)
  await worker.sweepAt(2 * WINDOW_MS)
  await eventually(() =>
    expect(worker.store.getRecord(SESSION)?.lease.claimStatus).toBe('released')
  )
  expect(worker.session()?.child).toBeUndefined()
  expect(agentSessionRecordRestValid(worker.store.getRecord(SESSION)!)).toBe(true)
})

it('keeps an agent whose open Dispatch holds, renewing its quiet clock as before', async () => {
  const worker = await quietWorker({ hold: 'holds' })
  await worker.sweepAt(10 * WINDOW_MS)
  expect(worker.session()?.child?.phase).toBe('ready')
  expect(worker.lastActivityAt()).toBe(START + 10 * WINDOW_MS)
})

it('keeps the agent under Never however long its Dispatch is quiet', async () => {
  const worker = await quietWorker()
  worker.setting.idleMs = null
  await worker.sweepAt(100 * WINDOW_MS)
  expect(worker.session()?.child?.phase).toBe('ready')
})

it('keeps an agent with work of its own past the Dispatch hold', async () => {
  const worker = await quietWorker()
  Object.assign(rig!.adapter, { holdsDispatch: () => true })
  await worker.sweepAt(3 * WINDOW_MS)
  expect(worker.session()?.child?.phase).toBe('ready')
  expect(worker.lastActivityAt()).toBe(START + 3 * WINDOW_MS)
})

it('leaves an early release reading any open Dispatch as owed work', async () => {
  const worker = await quietWorker()
  worker.clock.now = START + 3 * WINDOW_MS
  await worker.host.releaseIdleSession(SESSION, true)
  expect(worker.session()?.child?.phase).toBe('ready')
})

it('keeps the agent when something changes between its last read and the stop', async () => {
  // The second read is the stop's own section; a change after it is seen only by the cut's guard.
  let current: Awaited<ReturnType<typeof quietWorker>> | undefined
  const worker = await quietWorker({
    onHoldRead: (read) => {
      const session = current?.session()
      if (read === 2 && session) {
        session.operationalRevision = (session.operationalRevision ?? 0) + 1
      }
    }
  })
  current = worker
  await worker.sweepAt(2 * WINDOW_MS)
  expect(worker.session()?.child?.phase).toBe('ready')
  // A refusal is a real change, so the quiet clock restarts.
  expect(worker.lastActivityAt()).toBe(START + 2 * WINDOW_MS)
  expect(worker.store.getRecord(SESSION)?.lease.claimStatus).not.toBe('released')
})
