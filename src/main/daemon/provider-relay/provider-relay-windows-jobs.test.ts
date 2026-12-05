import { describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  terminated: 0,
  released: 0,
  releaseReturns: true
}))

vi.mock('../../windows/windows-job-object', () => ({
  windowsJobObjectApi: () => ({
    createKillOnCloseJob: () => ({}),
    assignProcessToJob: () => true,
    isProcessInJob: () => true,
    terminateJob: () => {
      state.terminated += 1
      return true
    },
    releaseJob: () => {
      state.released += 1
      return state.releaseReturns
    }
  })
}))
vi.mock('../../windows/windows-process-table', () => ({
  readWindowsProcessCreationTime: () => null,
  readWindowsProcessIdentityTableFresh: async () => []
}))

import type { ManagedProviderProcess } from '../../provider-process/managed-provider-process'
import { ProviderRelayWindowsJobs } from './provider-relay-windows-jobs'

type FakeRelay = {
  live: boolean
  attachedClientId: string | null
  closeRequested: boolean
  closeState?: { readonly closing: boolean; waitForClose(): Promise<void> }
  close: () => Promise<void>
}

function makeHarness(overrides: Partial<FakeRelay> = {}) {
  state.terminated = 0
  state.released = 0
  state.releaseReturns = true
  const relay: FakeRelay = {
    live: true,
    attachedClientId: null,
    closeRequested: false,
    close: async () => {},
    ...overrides
  }
  const relays = new Map<string, FakeRelay>()
  const jobs = new ProviderRelayWindowsJobs('win32', relays)
  const job = jobs.create()
  if (!job || job === 'unavailable') {
    throw new Error('expected a job')
  }
  const exited = Promise.withResolvers<void>()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: adopt reads only exitPromise and child.pid.
  const managed = {
    exitPromise: exited.promise,
    child: { pid: 7 }
  } as unknown as ManagedProviderProcess
  return { relay, relays, jobs, job, managed, exited }
}

const flushMicrotasks = async (): Promise<void> => {
  await Promise.resolve()
  await Promise.resolve()
}

describe('Windows relay job lifetime', () => {
  // STA-20816: natural exit must release immediately, before any app collects it or the daemon stops.
  it('releases the job at the root exit without waiting for retirement or daemon stop', async () => {
    const { relay, relays, jobs, job, managed, exited } = makeHarness()
    jobs.adopt('r1', job, managed, () => {})
    relays.set('r1', relay)
    jobs.bindRelay('r1', relay)

    relay.live = false
    exited.resolve()
    await flushMicrotasks()

    expect([state.released, state.terminated]).toEqual([1, 0])

    // A later daemon stop or retirement must not terminate the already-released job.
    relays.clear()
    await jobs.dispose(Promise.resolve(), 100)
    jobs.retire('r1')
    expect([state.released, state.terminated]).toEqual([1, 0])
  })

  it('terminates the job at root exit when Orca explicitly closed the agent', async () => {
    const { relay, relays, jobs, job, managed, exited } = makeHarness({ closeRequested: true })
    relays.set('r1', relay)
    jobs.adopt('r1', job, managed, () => {})

    relay.live = false
    exited.resolve()
    await flushMicrotasks()

    expect([state.released, state.terminated]).toEqual([0, 1])
  })

  it('preserves a naturally exited job even if dispose clears relays before exit microtasks flush', async () => {
    const { relay, relays, jobs, job, managed, exited } = makeHarness()
    jobs.adopt('r1', job, managed, () => {})
    relays.set('r1', relay)
    jobs.bindRelay('r1', relay)

    relay.live = false
    exited.resolve()
    // Simulate ProviderRelayHost.disposeOnce() clearing relays before exitPromise.then runs.
    relays.clear()
    await jobs.dispose(Promise.resolve(), 100)

    expect([state.released, state.terminated]).toEqual([1, 0])
  })

  it('terminates a still-live agent during daemon dispose', async () => {
    const { relay, relays, jobs, job, managed } = makeHarness({ live: true })
    relays.set('r1', relay)
    jobs.adopt('r1', job, managed, () => {})

    relays.clear()
    await jobs.dispose(Promise.resolve(), 20)

    expect([state.released, state.terminated]).toEqual([0, 1])
  })

  it('retries release instead of terminating when an earlier natural-exit release failed', async () => {
    const { relay, relays, jobs, job, managed, exited } = makeHarness()
    state.releaseReturns = false
    relays.set('r1', relay)
    jobs.adopt('r1', job, managed, () => {})

    relay.live = false
    exited.resolve()
    await flushMicrotasks()
    expect([state.released, state.terminated]).toEqual([1, 0])

    state.releaseReturns = true
    await jobs.dispose(Promise.resolve(), 20)
    expect([state.released, state.terminated]).toEqual([2, 0])
  })

  it('releases on retire after natural exit and terminates on retire after explicit close', async () => {
    for (const [closeRequested, expected] of [
      [false, [1, 0]],
      [true, [0, 1]]
    ] as const) {
      const { relay, relays, jobs, job, managed, exited } = makeHarness({
        live: false,
        closeRequested
      })
      relays.set('r1', relay)
      jobs.adopt('r1', job, managed, () => {})
      jobs.retire('r1')
      exited.resolve()
      await flushMicrotasks()
      expect([state.released, state.terminated]).toEqual(expected)
    }
  })

  it('waits for an in-flight explicit close before terminating the job on root exit', async () => {
    let closing = true
    const closeDone = Promise.withResolvers<void>()
    const { relay, relays, jobs, job, managed, exited } = makeHarness({
      closeRequested: true,
      closeState: {
        get closing() {
          return closing
        },
        waitForClose: () => closeDone.promise
      }
    })
    relays.set('r1', relay)
    jobs.adopt('r1', job, managed, () => {})

    relay.live = false
    exited.resolve()
    await flushMicrotasks()
    expect([state.released, state.terminated]).toEqual([0, 0])

    closing = false
    closeDone.resolve()
    await flushMicrotasks()
    expect([state.released, state.terminated]).toEqual([0, 1])
  })

  it('terminates live detached agents in endDetached and clears held ownership first', async () => {
    const { relay, relays, jobs, job, managed, exited } = makeHarness({
      live: true,
      attachedClientId: null
    })
    relays.set('r1', relay)
    jobs.adopt('r1', job, managed, () => {})

    const ended = jobs.endDetached(200)
    relay.live = false
    exited.resolve()
    expect(await ended).toBe(true)
    await flushMicrotasks()
    expect([state.released, state.terminated]).toEqual([0, 1])
  })

  it('proves terminateTree only for owned jobs that actually terminated, not released or unassigned ones', async () => {
    const unassigned = makeHarness({ closeRequested: true })
    unassigned.job.unassigned = true
    unassigned.relays.set('r-unassigned', unassigned.relay)
    unassigned.jobs.adopt('r-unassigned', unassigned.job, unassigned.managed, () => {})
    expect(await unassigned.jobs.terminateTree('r-unassigned')).toBe(false)

    const natural = makeHarness({ closeRequested: false })
    natural.relays.set('r-natural', natural.relay)
    natural.jobs.adopt('r-natural', natural.job, natural.managed, () => {})
    natural.relay.live = false
    natural.exited.resolve()
    await flushMicrotasks()
    expect(await natural.jobs.terminateTree('r-natural')).toBe(false)

    const closed = makeHarness({ closeRequested: true })
    closed.relays.set('r-closed', closed.relay)
    closed.jobs.adopt('r-closed', closed.job, closed.managed, () => {})
    expect(await closed.jobs.terminateTree('r-closed')).toBe(true)
    expect(await closed.jobs.terminateTree('r-closed')).toBe(true)
    closed.jobs.retire('r-closed')
    expect(await closed.jobs.terminateTree('r-closed')).toBe(false)
  })
})
