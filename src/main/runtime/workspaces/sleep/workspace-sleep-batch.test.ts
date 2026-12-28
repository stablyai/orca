import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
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

async function coordinator(
  opts: { ownsVm?: boolean; silentHost?: () => boolean; unreadableRecords?: boolean } = {}
) {
  const { WorkspaceSleepCoordinator } = await import('./workspace-sleep-runtime')
  const log: string[] = []
  const notices: WorkspaceSleepNotice[] = []
  const lifecycle = new WorkspaceLifecycleQueue()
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
    parts: {
      catalog: {
        listRepos: () => [{ id: 'repo-env', connectionId: null, executionHostId: 'runtime:env-1' }],
        showManagedWorktree: async (selector) => {
          await lookup.promise
          return { id: selector.slice(3), repoId: 'repo-1' }
        }
      },
      queries: {
        listTerminals: async () => {
          if (opts.silentHost?.()) {
            throw new Error('terminal_liveness_unavailable')
          }
          return []
        }
      },
      workspaces: {
        notifyWorkspaceSleep: (notice) => void notices.push(notice),
        workspaceLifecycle: lifecycle,
        workspaceSleepPlatform: platform
      }
    },
    ensureStructuredAgentSessionHost: () => Promise.reject(new Error('no chat host'))
  }
  const sleeps = new WorkspaceSleepCoordinator(runtime, {
    restoredPanes: { ensureRestoredPaneStarted: async () => null },
    stops: {
      sleepTerminalsForWorktree: async (selector) => {
        if (selector === `id:${A}` && opts.silentHost?.()) {
          throw new Error('terminal_liveness_unavailable')
        }
        log.push(`stop ${selector.slice(3)}`)
        return { ...stopped, postStopVerified: true }
      }
    },
    resume: {
      wakeRecordsForWorktree: () => {
        if (opts.unreadableRecords) {
          throw new Error('folder_workspace_not_found')
        }
        return []
      },
      resumeSleptWorkspaceAgents: async (worktreeId) => {
        log.push(`wake ${worktreeId}`)
      },
      wakeWindowHibernatedAgents: () => {}
    }
  })
  /** Holds a workspace's queue with an earlier command until released. */
  const holdQueue = (worktreeId: string) => {
    const hold = deferred()
    void lifecycle.submit(workspaceLifecycleKey('local', worktreeId), {
      kind: 'close',
      run: () => hold.promise
    })
    return hold.resolve
  }
  return { sleeps, log, notices, lifecycle, platform, resolveLookups: lookup.resolve, holdQueue }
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
  it('fails a project move, and never stops the workspace later, while its queue stays paused', async () => {
    load.resolve()
    let silent = true
    const { sleeps, log, lifecycle } = await coordinator({ silentHost: () => silent })
    const sleepForMove = (projectMovePauseId: string) =>
      sleeps.sleep({ targets: [target(A), target(B)], projectMovePauseId })
    // The first attempt gets no answer about A's terminals, which pauses A's queue.
    await sleepForMove('attempt-1')
    log.length = 0
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    onTestFinished(() => void vi.useRealTimers())

    const retried = vi.fn()
    void sleepForMove('attempt-2').then(retried)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(retried).toHaveBeenCalledWith([
      expect.objectContaining({ worktreeId: A, failure: 'workspace_sleep_turn_timeout' }),
      expect.not.objectContaining({ failure: expect.anything() })
    ])

    silent = false
    await vi.advanceTimersByTimeAsync(60_000)
    expect(lifecycle.hints()).toEqual({})
    expect(log).toEqual([`stop ${B}`])
  })

  describe('copies on other hosts', () => {
    const env = (environmentId: string) => ({ kind: 'environment' as const, environmentId })
    /** Server 'down' never answers, 'gone' has no such workspace, 'slow' waits for `release`. */
    async function withServers() {
      load.resolve()
      const all = await coordinator({ ownsVm: true })
      const slow = deferred()
      const answer = all.platform.callEnvironment
      all.platform.callEnvironment = async (environmentId, method, ...rest) => {
        all.log.push(`ask ${environmentId}`)
        if (environmentId === 'down') {
          throw new Error('timed out')
        }
        if (environmentId === 'gone') {
          throw Object.assign(new Error('No such workspace.'), { code: 'selector_not_found' })
        }
        if (environmentId === 'slow') {
          await slow.promise
        }
        return answer(environmentId, method, ...rest)
      }
      return { ...all, release: slow.resolve }
    }

    it('sleeps the open copy whatever the others answer, and names only those that may still run', async () => {
      const { sleeps, log, notices } = await withServers()
      const [slept] = await sleeps.sleep({
        targets: [{ ...target(A), twinTerminalHosts: [env('down'), env('gone'), env('env-1')] }]
      })

      expect(slept.failure).toBeUndefined()
      expect(slept.unstoppedHosts).toEqual([env('down')])
      expect(log.indexOf(`stop ${A}`)).toBeLessThan(log.indexOf('ask down'))
      expect(log).toContain(`terminal.sleep ${ENV}`)
      expect(notices.at(-1)).toMatchObject({ phase: 'ended', slept: true })
    })

    it('stops the others only once the open copy proved its own stop', async () => {
      const { sleeps, log } = await withServers()
      const [kept] = await sleeps.sleep({
        targets: [{ ...target(A), terminalHost: env('down'), twinTerminalHosts: [self] }]
      })

      expect(kept.failure).toBe('timed out')
      expect(log).toEqual(['ask down'])
    })

    // Stopped later, a shell the user opened there meanwhile would die.
    it('stops the others without waiting for a slow chat or the rest of the batch', async () => {
      const { sleeps, log, release } = await withServers()
      const sleeping = sleeps.sleep({
        targets: [
          { ...target(A), twinTerminalHosts: [env('env-1')], chatHosts: [env('slow')] },
          target(B)
        ]
      })

      await vi.waitFor(() => expect(log).toContain(`terminal.sleep ${ENV}`))
      release()
      await sleeping
    })

    // A shell the user just reopened must not be stopped by the rest of the sleep.
    it('leaves the others alone once the user reopened the workspace', async () => {
      const { sleeps, log, holdQueue } = await withServers()
      const release = holdQueue(A)
      const sleeping = sleeps.sleep({
        targets: [{ ...target(A), twinTerminalHosts: [env('env-1')] }]
      })
      sleeps.noteReopened(A)
      release()

      const [slept] = await sleeping
      expect(log).toEqual([`stop ${A}`])
      expect(slept.unstoppedHosts).toBeUndefined()
    })

    it('ends only after the last copy, without holding up the batch', async () => {
      const { sleeps, log, notices, release } = await withServers()
      const sleeping = sleeps.sleep({
        targets: [{ ...target(A), twinTerminalHosts: [env('slow')] }, target(B)]
      })
      await vi.waitFor(() => expect(log).toContain(`suspend ${B}`))
      expect(notices.filter(({ phase }) => phase === 'ended')).toMatchObject([{ worktreeId: B }])

      release()
      await sleeping
      expect(notices.at(-1)).toMatchObject({ worktreeId: A, phase: 'ended', slept: true })
    })
  })

  it('always ends a sleep it started, so the window lets go of the panes', async () => {
    load.resolve()
    const { sleeps, notices } = await coordinator({ unreadableRecords: true })

    await sleeps.sleep({ targets: [target(A)] })

    expect(notices.map((notice) => notice.phase)).toEqual(['started', 'ended'])
  })
})
