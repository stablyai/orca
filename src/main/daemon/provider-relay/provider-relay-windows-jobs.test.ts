import { describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(
  (): {
    terminated: number
    released: number
    terminateReturns: boolean
    releaseReturns: boolean
    assignReturns: boolean
    holdsReturns: boolean | null
    creationTimes: Map<number, number>
    processTable: { pid: number; ppid: number; name: string; creationTimeMs: number }[]
    readTable:
      | (() => Promise<{ pid: number; ppid: number; name: string; creationTimeMs: number }[]>)
      | null
  } => ({
    terminated: 0,
    released: 0,
    terminateReturns: true,
    releaseReturns: true,
    assignReturns: true,
    holdsReturns: true,
    creationTimes: new Map<number, number>(),
    processTable: [],
    readTable: null
  })
)

vi.mock('../../windows/windows-job-object', () => ({
  windowsJobObjectApi: () => ({
    createKillOnCloseJob: () => ({}),
    assignProcessToJob: () => state.assignReturns,
    isProcessInJob: () => state.holdsReturns,
    terminateJob: () => {
      state.terminated += 1
      return state.terminateReturns
    },
    releaseJob: () => {
      state.released += 1
      return state.releaseReturns
    }
  })
}))
vi.mock('../../windows/windows-process-table', () => ({
  readWindowsProcessCreationTime: (pid: number) => state.creationTimes.get(pid) ?? null,
  readWindowsProcessIdentityTableFresh: async () =>
    state.readTable ? state.readTable() : state.processTable
}))

import type { ManagedProviderProcess } from '../../provider-process/managed-provider-process'
import { ProviderRelayWindowsJobs } from './provider-relay-windows-jobs'

type FakeRelay = {
  live: boolean
  attachedClientId: string | null
  closeRequested: boolean
  close: () => Promise<void>
}

function makeHarness(overrides: Partial<FakeRelay> = {}) {
  state.terminated = 0
  state.released = 0
  state.terminateReturns = true
  state.releaseReturns = true
  state.assignReturns = true
  state.holdsReturns = true
  state.creationTimes.clear()
  state.processTable = []
  state.readTable = null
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

  it('fails closed on tree reap when terminateJob fails and retries never falsely report exited', async () => {
    const { relay, relays, jobs, job, managed } = makeHarness({ closeRequested: true })
    state.terminateReturns = false
    relays.set('r1', relay)
    jobs.adopt('r1', job, managed, () => {})
    const kill = vi.fn(() => true)
    const tree = jobs.tree('r1', { kill }, () => false)
    expect(tree).toBeDefined()

    expect(await tree!.reap()).toBe('unverifiable')
    expect(await tree!.reap()).toBe('unverifiable')
    expect(tree!.treeVerdict).toBe('unverifiable')
    expect(tree!.forcedReapAttempted).toBe(true)
    expect(tree!.killDelivered).toBe(false)
    expect(kill).toHaveBeenCalledWith('SIGKILL')
    expect(state.terminated).toBe(1)
  })

  it('does not terminate the job on reap after a natural exit even if release failed', async () => {
    const { relay, relays, jobs, job, managed, exited } = makeHarness({ closeRequested: false })
    state.releaseReturns = false
    relays.set('r1', relay)
    jobs.adopt('r1', job, managed, () => {})
    const kill = vi.fn(() => true)
    const tree = jobs.tree('r1', { kill }, () => true)
    expect(tree).toBeDefined()

    relay.live = false
    exited.resolve()
    await flushMicrotasks()

    expect(await tree!.reap()).toBe('unverifiable')
    expect([state.released, state.terminated]).toEqual([1, 0])
    expect(kill).not.toHaveBeenCalled()
  })

  it('returns no job tree for an unassigned root and fails closed when catchUp saw an unowned descendant', async () => {
    const unassigned = makeHarness({ closeRequested: true })
    unassigned.job.unassigned = true
    unassigned.relays.set('r1', unassigned.relay)
    unassigned.jobs.adopt('r1', unassigned.job, unassigned.managed, () => {})
    expect(unassigned.jobs.tree('r1', { kill: () => true }, () => true)).toBeUndefined()

    const escaped = makeHarness({ closeRequested: true })
    state.assignReturns = false
    state.holdsReturns = false
    state.creationTimes.set(7, 100)
    state.creationTimes.set(8, 200)
    state.processTable = [
      { pid: 7, ppid: 1, name: 'codex.exe', creationTimeMs: 100 },
      { pid: 8, ppid: 7, name: 'helper.exe', creationTimeMs: 200 }
    ]
    escaped.relays.set('r2', escaped.relay)
    escaped.jobs.adopt('r2', escaped.job, escaped.managed, () => {})
    const tree = escaped.jobs.tree('r2', { kill: () => true }, () => true)
    await flushMicrotasks()

    expect(await tree!.reap()).toBe('unverifiable')
    expect(tree!.treeVerdict).toBe('unverifiable')
    expect(tree!.killDelivered).toBe(true)
    expect(state.terminated).toBe(1)
  })

  it('fails closed when a breakaway descendant escapes after initial catchUp finishes', async () => {
    const { relay, relays, jobs, job, managed } = makeHarness({ closeRequested: true })
    state.creationTimes.set(7, 100)
    state.processTable = [{ pid: 7, ppid: 1, name: 'codex.exe', creationTimeMs: 100 }]
    relays.set('r1', relay)
    jobs.adopt('r1', job, managed, () => {})
    const tree = jobs.tree('r1', { kill: () => true }, () => false)
    await flushMicrotasks()

    // A breakaway child starts later while the agent runs.
    state.assignReturns = false
    state.holdsReturns = false
    state.creationTimes.set(9, 250)
    state.processTable = [
      { pid: 7, ppid: 1, name: 'codex.exe', creationTimeMs: 100 },
      { pid: 9, ppid: 7, name: 'bash.exe', creationTimeMs: 250 }
    ]

    await tree!.capture()
    expect(await tree!.reap()).toBe('unverifiable')
    expect(tree!.treeVerdict).toBe('unverifiable')
    expect(state.terminated).toBe(1)
  })

  it('waits for an in-flight catchUp scan before claiming tree exit on immediate close', async () => {
    const { relay, relays, jobs, job, managed } = makeHarness({ closeRequested: true })
    const delayed = Promise.withResolvers<typeof state.processTable>()
    const logged: string[] = []
    state.assignReturns = false
    state.holdsReturns = false
    state.creationTimes.set(7, 100)
    state.creationTimes.set(11, 150)
    state.readTable = () => delayed.promise

    relays.set('r1', relay)
    jobs.adopt('r1', job, managed, (event) => logged.push(event))
    const tree = jobs.tree('r1', { kill: () => true }, () => true)

    const capturePromise = tree!.capture()
    delayed.resolve([
      { pid: 7, ppid: 1, name: 'codex.exe', creationTimeMs: 100 },
      { pid: 11, ppid: 7, name: 'helper.exe', creationTimeMs: 150 }
    ])
    await capturePromise

    expect(logged).toContain('relay-tree-unowned')
    expect(await tree!.reap()).toBe('unverifiable')
    expect(tree!.treeVerdict).toBe('unverifiable')
    expect(state.terminated).toBe(1)
  })
})
