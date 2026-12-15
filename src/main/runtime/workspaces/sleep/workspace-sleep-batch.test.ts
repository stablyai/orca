import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { WorkspaceLifecycleQueue } from '../lifecycle/workspace-lifecycle-queue'
import { workspaceLifecycleKey } from '../lifecycle/workspace-lifecycle-commands'
import type {
  WorkspaceSleepNotice,
  WorkspaceSleepTarget
} from '../../../../shared/workspace/lifecycle/workspace-sleep'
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

async function coordinator(opts: { ownsVm?: boolean } = {}) {
  const { WorkspaceSleepCoordinator } = await import('./workspace-sleep-runtime')
  const log: string[] = []
  const notices: WorkspaceSleepNotice[] = []
  const retries: (() => void)[] = []
  const lifecycle = new WorkspaceLifecycleQueue(
    () => new Promise<void>((resolve) => retries.push(resolve))
  )
  const retry = () => retries.splice(0).forEach((resolve) => resolve())
  const lookup = deferred()
  const stopped = { stopped: 0, stoppedPtyIds: [], livePtyIds: [], postStopVerified: true }
  const platform: WorkspaceSleepPlatform = {
    callEnvironment: async (_environmentId, method) => {
      log.push(`${method} ${ENV}`)
      return { id: 'rpc', ok: true, result: stopped, _meta: { runtimeId: 'env-1' } }
    },
    ownsVm: () => opts.ownsVm === true,
    suspendVm: async (worktreeId) => {
      if (opts.ownsVm) {
        log.push(`suspend ${worktreeId}`)
      }
    },
    acceptWake: () => ({ sshHeld: false, sshUserDisconnects: 0 }),
    resumeVm: async () => null
  }
  const runtime: WorkspaceSleepRuntime = {
    workspaceLifecycle: lifecycle,
    workspaceSleepPlatform: platform,
    listRepos: () => [{ id: 'repo-env', connectionId: null, executionHostId: 'runtime:env-1' }],
    showManagedWorktree: async (selector) => {
      await lookup.promise
      return { id: selector.slice(3), repoId: 'repo-1' }
    },
    listTerminals: async () => [],
    sleepTerminalsForWorktree: async (selector) => {
      log.push(`stop ${selector.slice(3)}`)
      return { ...stopped, postStopVerified: true }
    },
    ensureStructuredAgentSessionHost: () => Promise.reject(new Error('no chat host')),
    notifyWorkspaceSleep: (notice) => {
      notices.push(notice)
    },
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
  return {
    sleeps,
    log,
    notices,
    lifecycle,
    platform,
    resolveLookups: lookup.resolve,
    holdQueue,
    retry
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

  it('unblocks healthy batch siblings when a target queue pauses after admission, then resumes cleanly', async () => {
    const { sleeps, log, notices, lifecycle, retry } = await coordinator({ ownsVm: true })
    const hold = deferred()
    let reachable = false
    const preceding = lifecycle.submit(workspaceLifecycleKey('local', B), {
      kind: 'sleep',
      run: () => hold.promise,
      outcome: () => 'unverifiable',
      observe: async () => {
        if (!reachable) {
          throw new Error('terminal_liveness_unavailable')
        }
      }
    })

    const batch = sleeps.sleep({ targets: [target(A), target(B)] })
    load.resolve()
    hold.resolve()
    await preceding

    const settled = await Promise.race([
      vi
        .waitFor(() => {
          expect(log).toContain(`suspend ${A}`)
          expect(notices).toContainEqual(
            expect.objectContaining({ worktreeId: A, phase: 'ended', slept: true })
          )
        })
        .then(() => 'unblocked' as const),
      new Promise<'timed_out'>((resolve) => setTimeout(() => resolve('timed_out'), 150))
    ])
    expect(settled).toBe('unblocked')
    expect(log).not.toContain(`stop ${B}`)

    reachable = true
    retry()
    const outcomes = await batch
    expect(log).toEqual([`stop ${A}`, `suspend ${A}`, `stop ${B}`, `suspend ${B}`])
    expect(outcomes.map((o) => ({ worktreeId: o.worktreeId, failure: o.failure }))).toEqual([
      { worktreeId: A, failure: undefined },
      { worktreeId: B, failure: undefined }
    ])
  })

  it('recognizes a paused folder workspace key and unblocks healthy batch siblings', async () => {
    const folderId = 'folder:00000000-0000-0000-0000-000000000001'
    const { sleeps, log, notices, lifecycle, resolveLookups, retry } = await coordinator({
      ownsVm: true
    })
    let reachable = false
    await lifecycle.submit(workspaceLifecycleKey('local', folderId), {
      kind: 'sleep',
      run: async () => {},
      outcome: () => 'unverifiable',
      observe: async () => {
        if (!reachable) {
          throw new Error('terminal_liveness_unavailable')
        }
      }
    })
    expect(lifecycle.pausedKeys()).toEqual([workspaceLifecycleKey('local', folderId)])

    resolveLookups()
    const batch = sleeps.sleep({ targets: [target(folderId), target(A)] })
    load.resolve()

    const settled = await Promise.race([
      vi
        .waitFor(() => {
          expect(log).toContain(`suspend ${A}`)
          expect(notices).toContainEqual(
            expect.objectContaining({ worktreeId: A, phase: 'ended', slept: true })
          )
        })
        .then(() => 'unblocked' as const),
      new Promise<'timed_out'>((resolve) => setTimeout(() => resolve('timed_out'), 150))
    ])
    expect(settled).toBe('unblocked')
    expect(log).not.toContain(`stop ${folderId}`)

    reachable = true
    retry()
    const outcomes = await batch
    expect(log).toEqual([`stop ${A}`, `suspend ${A}`, `stop ${folderId}`, `suspend ${folderId}`])
    expect(outcomes.map((o) => ({ worktreeId: o.worktreeId, failure: o.failure }))).toEqual([
      { worktreeId: folderId, failure: undefined },
      { worktreeId: A, failure: undefined }
    ])
  })

  it('unblocks healthy batch siblings when the target sleep is the second waiter behind a pausing head', async () => {
    const { sleeps, log, notices, lifecycle, retry } = await coordinator({ ownsVm: true })
    const hold = deferred()
    let reachable = false
    const preceding = lifecycle.submit(workspaceLifecycleKey('local', B), {
      kind: 'sleep',
      run: () => hold.promise,
      outcome: () => 'unverifiable',
      observe: async () => {
        if (!reachable) {
          throw new Error('terminal_liveness_unavailable')
        }
      }
    })
    const earlierWake = sleeps.wake(B)
    const batch = sleeps.sleep({ targets: [target(A), target(B)] })

    load.resolve()
    hold.resolve()
    await preceding

    const settled = await Promise.race([
      vi
        .waitFor(() => {
          expect(log).toContain(`suspend ${A}`)
          expect(notices).toContainEqual(
            expect.objectContaining({ worktreeId: A, phase: 'ended', slept: true })
          )
        })
        .then(() => 'unblocked' as const),
      new Promise<'timed_out'>((resolve) => setTimeout(() => resolve('timed_out'), 150))
    ])
    expect(settled).toBe('unblocked')
    expect(log).not.toContain(`wake ${B}`)
    expect(log).not.toContain(`stop ${B}`)

    reachable = true
    retry()
    await earlierWake
    const outcomes = await batch
    expect(log).toEqual([`stop ${A}`, `suspend ${A}`, `wake ${B}`, `stop ${B}`, `suspend ${B}`])
    expect(outcomes.map((o) => ({ worktreeId: o.worktreeId, failure: o.failure }))).toEqual([
      { worktreeId: A, failure: undefined },
      { worktreeId: B, failure: undefined }
    ])
  })
})
