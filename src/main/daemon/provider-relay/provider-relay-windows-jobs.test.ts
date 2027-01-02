import { describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  terminated: 0,
  released: 0,
  terminateReturns: true,
  releaseReturns: true
}))

vi.mock('../../windows/windows-job-object', () => ({
  windowsJobObjectApi: () => ({
    createKillOnCloseJob: () => ({}),
    assignProcessToJob: () => true,
    isProcessInJob: () => true,
    terminateJob: () => {
      state.terminated += 1
      return state.terminateReturns
    },
    releaseJob: () => {
      state.released += 1
      return state.releaseReturns
    },
    cancelSpawn: () => {}
  })
}))
vi.mock('../../windows/windows-process-table', () => ({
  readWindowsProcessCreationTime: () => null,
  windowsProcessTreeAddon: () => null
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
  state.terminateReturns = true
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

  it('records endExited only after positive pre-assignment ownership and successful job termination', async () => {
    const runCase = async (setup: (job: ReturnType<typeof makeHarness>['job']) => void) => {
      const { relay, relays, jobs, job, managed } = makeHarness({
        live: false,
        closeRequested: true
      })
      relays.set('r1', relay)
      setup(job)
      jobs.adopt('r1', job, managed, () => {})
      await flushMicrotasks()
      return jobs.endExited('r1')
    }

    expect({
      'suspended spawn before run': await runCase((job) => {
        job.assignedBeforeRun = true
      }),
      'suspended spawn with failed terminateJob': await runCase((job) => {
        job.assignedBeforeRun = true
        state.terminateReturns = false
      }),
      'unowned spawn': await runCase(() => {})
    }).toEqual({
      'suspended spawn before run': true,
      'suspended spawn with failed terminateJob': false,
      'unowned spawn': false
    })
  })
})
