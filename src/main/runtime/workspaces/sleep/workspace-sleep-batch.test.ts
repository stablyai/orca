import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WorkspaceLifecycleQueue } from '../lifecycle/workspace-lifecycle-queue'
import { workspaceLifecycleKey } from '../lifecycle/workspace-lifecycle-commands'
import type { WorkspaceSleepTarget } from '../../../../shared/workspace/lifecycle/workspace-sleep'
import type { WorkspaceSleepPlatform } from './workspace-sleep-platform'
import type { WorkspaceSleepRuntime } from './workspace-sleep-runtime'

const A = 'repo-1::/a'
const B = 'repo-1::/b'
const C = 'repo-1::/c'
const ENV = 'repo-env::/e'
// No repo id in the id, so both the sleep and the wake must look the workspace up first.
const LOOKED_UP = 'looked-up'

function deferred() {
  let resolve!: () => void
  let reject!: (error: unknown) => void
  const promise = new Promise<void>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

const self = { kind: 'self' as const }
const target = (worktreeId: string): WorkspaceSleepTarget => ({
  worktreeId,
  terminalHost: worktreeId === ENV ? { kind: 'environment', environmentId: 'env-1' } : self,
  chatHosts: []
})

async function coordinator(opts: { ownsVm?: boolean; unverifiableStop?: boolean } = {}) {
  const { WorkspaceSleepCoordinator } = await import('./workspace-sleep-runtime')
  const log: string[] = []
  const lifecycle = new WorkspaceLifecycleQueue()
  const pendingLookups: ReturnType<typeof deferred>[] = []
  let lookupsResolved = false
  let vmId = 'original-vm'
  const stopped = { stopped: 0, stoppedPtyIds: [], livePtyIds: [], postStopVerified: true }
  const platform: WorkspaceSleepPlatform = {
    callEnvironment: async (_environmentId, method) => {
      log.push(`${method} ${ENV}`)
      return { id: 'rpc', ok: true, result: stopped, _meta: { runtimeId: 'env-1' } }
    },
    vmId: () => (opts.ownsVm ? vmId : undefined),
    suspendVm: async (worktreeId, expectedVmId) => {
      if (opts.ownsVm && (expectedVmId === undefined || expectedVmId === vmId)) {
        log.push(`suspend ${worktreeId}`)
        return true
      }
      return false
    },
    acceptWake: () => ({ sshHeld: false, sshUserDisconnects: 0 }),
    resumeVm: async () => null
  }
  const runtime: WorkspaceSleepRuntime = {
    workspaceLifecycle: lifecycle,
    workspaceSleepPlatform: platform,
    listRepos: () => [{ id: 'repo-env', connectionId: null, executionHostId: 'runtime:env-1' }],
    showManagedWorktree: async (selector) => {
      if (!lookupsResolved) {
        const pending = deferred()
        pendingLookups.push(pending)
        await pending.promise
      }
      return { id: selector.slice(3), repoId: 'repo-1' }
    },
    listTerminals: async () => [],
    sleepTerminalsForWorktree: async (selector) => {
      log.push(`stop ${selector.slice(3)}`)
      return opts.unverifiableStop
        ? {
            ...stopped,
            postStopVerified: false,
            postStopFailure: 'terminal_liveness_unavailable'
          }
        : { ...stopped, postStopVerified: true }
    },
    ensureStructuredAgentSessionHost: () => Promise.reject(new Error('no chat host')),
    notifyWorkspaceSleep: () => {},
    wakeRecordsForWorktree: () => [],
    resumeSleptWorkspaceAgents: async (worktreeId) => {
      log.push(`wake ${worktreeId}`)
    },
    ensureRestoredPaneStarted: async () => null,
    wakeWindowHibernatedAgents: () => {}
  }
  const sleeps = new WorkspaceSleepCoordinator(runtime)
  /** Holds a workspace's queue with an earlier command until released. */
  const holdQueue = (worktreeId: string) => {
    const hold = deferred()
    void lifecycle.submit(workspaceLifecycleKey('local', worktreeId), {
      kind: 'close',
      run: () => hold.promise
    })
    return hold.resolve
  }
  const replaceVm = () => {
    vmId = 'replacement-vm'
  }
  const resolveLookups = () => {
    lookupsResolved = true
    pendingLookups.splice(0).forEach((pending) => pending.resolve())
  }
  const resolveLookupCall = (index: number) => pendingLookups[index]?.resolve()
  return {
    sleeps,
    log,
    lifecycle,
    platform,
    resolveLookups,
    resolveLookupCall,
    holdQueue,
    replaceVm
  }
}

describe('WorkspaceSleepCoordinator admission', () => {
  let load: ReturnType<typeof deferred>
  let loadsStarted = 0

  beforeEach(() => {
    // The phone route's chat stop finds no chat host and logs it.
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.resetModules()
    load = deferred()
    load.promise.catch(() => {})
    const gate = load.promise
    loadsStarted = 0
    // The execution graph loads lazily; holding that load open models a cold first Sleep.
    vi.doMock('./workspace-sleep-execution', async (importOriginal) => {
      loadsStarted += 1
      await gate
      return importOriginal()
    })
  })

  // A load left pending would hold the module graph for the next test.
  afterEach(() => {
    load.resolve()
    vi.restoreAllMocks()
  })

  type Coordinator = Awaited<ReturnType<typeof coordinator>>['sleeps']
  const sleepBatch = (sleeps: Coordinator, worktreeId: string) =>
    sleeps.sleep({ targets: [target(worktreeId)] })
  const sleepFromPhone = (sleeps: Coordinator, worktreeId: string) =>
    sleeps.sleepOwnWorktree(worktreeId, { replyOnAcceptance: true })
  const routes = [
    ['an explicit local workspace', A, 'stop', sleepBatch],
    ['a paired environment workspace', ENV, 'terminal.sleep', sleepBatch],
    ['a workspace found by lookup', LOOKED_UP, 'stop', sleepBatch],
    ['a phone sleep answered on acceptance', A, 'stop', sleepFromPhone]
  ] as const

  it.each(routes)(
    'a later wake of %s waits behind the earlier sleep, cold and warm',
    async (_route, worktreeId, stop, launch) => {
      const { sleeps, log, lifecycle, resolveLookups } = await coordinator()
      // A phone sleep answers on acceptance, so wait for its queue rather than its reply.
      const drained = () => vi.waitFor(() => expect(lifecycle.hints()).toEqual({}))
      // Building the coordinator leaves the execution graph unloaded until a sleep runs.
      expect(loadsStarted).toBe(0)
      const sleep = () => launch(sleeps, worktreeId)
      const sleptCold = sleep()
      const wokeCold = sleeps.wake(worktreeId)
      const wokeOther = sleeps.wake(B)
      resolveLookups()
      await flush()
      // B's queue is independent; this workspace's wake waits behind its loading sleep.
      expect(log).toEqual([`wake ${B}`])

      load.resolve()
      await Promise.all([sleptCold, wokeCold, wokeOther])
      await drained()
      expect(log).toEqual([`wake ${B}`, `${stop} ${worktreeId}`, `wake ${worktreeId}`])

      // Loaded: a sleep and wake asked for in the same tick still keep that order, both ways.
      log.length = 0
      await Promise.all([sleep(), sleeps.wake(worktreeId)])
      await Promise.all([sleeps.wake(worktreeId), sleep()])
      await drained()
      expect(log).toEqual([
        `${stop} ${worktreeId}`,
        `wake ${worktreeId}`,
        `wake ${worktreeId}`,
        `${stop} ${worktreeId}`
      ])
    }
  )

  it('keeps the VM up for a workspace reopened before its loading sleep runs', async () => {
    const { sleeps, log, lifecycle, holdQueue } = await coordinator({ ownsVm: true })
    const releaseC = holdQueue(C)
    const batch = sleeps.sleep({ targets: [target(A), target(B), target(C)] })
    sleeps.noteReopened(A)
    // C's sleep is cancelled while queued; it must not hold B's suspend.
    const deleted = lifecycle.submit(workspaceLifecycleKey('local', C), {
      kind: 'delete',
      run: async () => {},
      delete: { key: 'delete', force: false, label: C }
    })
    load.resolve()
    const outcomes = await batch
    expect(log).toEqual([`stop ${A}`, `stop ${B}`, `suspend ${B}`])
    expect(outcomes.map((outcome) => outcome.failure)).toEqual([
      undefined,
      undefined,
      'workspace_deleted'
    ])
    releaseC()
    await deleted
  })

  it('frees every queue, then rejects the sleep, when its execution cannot load', async () => {
    const { sleeps, log, lifecycle, holdQueue } = await coordinator()
    const releaseB = holdQueue(B)
    const batch = sleeps.sleep({ targets: [target(A), target(B)] }).then(
      () => null,
      (error: unknown) => error
    )
    const wokeA = sleeps.wake(A)
    const wokeB = sleeps.wake(B)
    load.reject(new Error('chunk_load_failed'))
    await wokeA
    // A failed on its turn and moved on; B's sleep still waits behind its earlier command.
    expect(log).toEqual([`wake ${A}`])

    releaseB()
    const rejection = await batch
    await wokeB
    expect(log).toEqual([`wake ${A}`, `wake ${B}`])
    // Vitest may report a rejected mocked load under its own message.
    expect(String(rejection)).toMatch(/chunk_load_failed|mocking a module/)
    expect(lifecycle.hints()).toEqual({})
  })

  it('settles a hostGone batch without suspending when a queued sleep hits a close fence', async () => {
    const { sleeps, log, lifecycle, resolveLookups } = await coordinator({ ownsVm: true })
    const close = deferred()
    const closed = lifecycle.submit(workspaceLifecycleKey('runtime:env-1', ENV), {
      kind: 'close',
      run: () => close.promise,
      outcome: () => 'unverifiable'
    })
    const batch = sleeps.sleep({ targets: [target(ENV), target(A)], hostGone: true })
    resolveLookups()
    load.resolve()
    close.resolve()
    await closed

    const outcomes = await batch
    expect(outcomes.map((outcome) => outcome.failure)).toEqual([
      'workspace_lifecycle_paused',
      undefined
    ])
    expect(log).toEqual([`stop ${A}`])
  })

  it('keeps a replacement VM running when it attaches during a queued hostGone sleep', async () => {
    const { sleeps, log, holdQueue, resolveLookups, replaceVm } = await coordinator({
      ownsVm: true
    })
    const release = holdQueue(A)
    const batch = sleeps.sleep({ targets: [target(A)], hostGone: true })
    replaceVm()
    resolveLookups()
    load.resolve()
    release()
    await batch

    expect(log).toEqual([`stop ${A}`])
  })

  it('consents only to the VM bound at the unverifiable failure, not a successor bound before the click', async () => {
    const { sleeps, log, resolveLookups, replaceVm } = await coordinator({
      ownsVm: true,
      unverifiableStop: true
    })
    load.resolve()
    const [failed] = await sleeps.sleep({ targets: [target(A)] })
    expect(failed?.expectedVmId).toBe('original-vm')
    expect(failed?.unverifiable).toBe(true)

    replaceVm()
    const [retried] = await sleeps.sleep({
      targets: [{ ...target(A), expectedVmId: failed?.expectedVmId }],
      hostGone: true
    })
    resolveLookups()

    expect(retried?.failure).toBe('terminal_liveness_unavailable')
    expect(log).not.toContain(`suspend ${A}`)
  })

  it('does not suspend a batch peer while a superseded target is unverified', async () => {
    const { sleeps, log, holdQueue, resolveLookups } = await coordinator({ ownsVm: true })
    const release = holdQueue(A)
    const batch = sleeps.sleep({ targets: [target(A), target(B)] })
    const forced = sleeps.sleep({ targets: [target(A)], hostGone: true })
    resolveLookups()
    load.resolve()
    await flush()
    release()

    const [outcomes, forcedOutcomes] = await Promise.all([batch, forced])
    expect(outcomes.map((outcome) => outcome.failure)).toEqual([
      'superseded_by_host_gone_sleep',
      undefined
    ])
    expect(forcedOutcomes.map((outcome) => outcome.failure)).toEqual([undefined])
    expect(log).toEqual([`stop ${B}`, `stop ${A}`, `suspend ${A}`])
  })

  it('settles overlapping batches when a late-bound ordinary Sleep arrives behind a forced one', async () => {
    const { sleeps, log, resolveLookupCall } = await coordinator({ ownsVm: true })
    load.resolve()
    const ordinary = sleeps.sleep({ targets: [target(A), target(LOOKED_UP)] })
    await flush()
    const forced = sleeps.sleep({ targets: [target(A), target(LOOKED_UP)], hostGone: true })
    await flush()
    // The forced batch binds the looked-up workspace first; the older ordinary target after.
    resolveLookupCall(1)
    await flush()
    resolveLookupCall(0)

    const [ordinaryOutcomes, forcedOutcomes] = await Promise.all([ordinary, forced])
    expect(ordinaryOutcomes.map((outcome) => outcome.failure)).toEqual([
      undefined,
      'superseded_by_host_gone_sleep'
    ])
    expect(forcedOutcomes.map((outcome) => outcome.failure)).toEqual([undefined, undefined])
    expect(log.filter((entry) => entry.startsWith('suspend'))).toHaveLength(2)
    expect(log).toContain(`suspend ${A}`)
    expect(log).toContain(`suspend ${LOOKED_UP}`)
  })

  it('refuses a forced Sleep that binds behind a later-arrived running ordinary Sleep', async () => {
    const { sleeps, log, resolveLookupCall } = await coordinator({ ownsVm: true })
    load.resolve()
    // Forced batch first: its looked-up target reserves seq0 and keeps resolving.
    const forced = sleeps.sleep({ targets: [target(LOOKED_UP), target(A)], hostGone: true })
    await flush()
    const ordinary = sleeps.sleep({ targets: [target(LOOKED_UP), target(A)] })
    await flush()
    // Ordinary binds first and, past the bounded lookup-order wait, runs ahead on both queues.
    resolveLookupCall(1)
    await vi.waitFor(
      () => {
        expect(log).toContain(`stop ${LOOKED_UP}`)
        expect(log).toContain(`stop ${A}`)
      },
      { timeout: 3_000, interval: 10 }
    )
    resolveLookupCall(0)

    const [ordinaryOutcomes, forcedOutcomes] = await Promise.all([ordinary, forced])
    expect(ordinaryOutcomes.map((outcome) => outcome.failure)).toEqual([undefined, undefined])
    expect(forcedOutcomes.map((outcome) => outcome.failure)).toEqual([
      'workspace_lifecycle_paused',
      undefined
    ])
    expect(log.filter((entry) => entry.startsWith('suspend'))).toHaveLength(2)
    expect(log).toContain(`suspend ${LOOKED_UP}`)
    expect(log).toContain(`suspend ${A}`)
  })
})
