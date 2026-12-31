import { describe, expect, it } from 'vitest'
import { queueWorkspaceDelete, workspaceLifecycleKey } from './workspace-lifecycle-commands'
import { WorkspaceLifecycleQueue } from './workspace-lifecycle-queue'
import { WORKSPACE_DELETED_ERROR, type LifecycleCommand } from './workspace-lifecycle-command'

const KEY = 'local|repo-1::/wt'

function deferred<T = void>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

function gated<T>(
  log: string[],
  name: string,
  kind: LifecycleCommand<T>['kind'],
  value: T,
  extra: Partial<LifecycleCommand<T>> = {}
) {
  const gate = deferred()
  const command: LifecycleCommand<T> = {
    kind,
    run: async () => {
      log.push(`start ${name}`)
      await gate.promise
      log.push(`end ${name}`)
      return value
    },
    ...extra
  }
  return { command, release: () => gate.resolve() }
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0))

const deleteOptions = (key: string, force = false) => ({
  delete: { key, force, label: 'repo-1::/wt' }
})

/** A queue whose retries after a silent owner wait for the test to release them. */
function manualRetryQueue() {
  const retries: (() => void)[] = []
  const queue = new WorkspaceLifecycleQueue(
    () => new Promise<void>((resolve) => retries.push(resolve))
  )
  return { queue, retry: () => retries.splice(0).forEach((resolve) => resolve()) }
}

describe('WorkspaceLifecycleQueue', () => {
  it('runs one command at a time, in the order accepted, without merging kinds', async () => {
    const queue = new WorkspaceLifecycleQueue()
    const log: string[] = []
    const sleep = gated(log, 'sleep', 'sleep', 'slept')
    const close = gated(log, 'close', 'close', 'closed')
    const secondSleep = gated(log, 'sleep-2', 'sleep', 'slept-2')
    const replies = [
      queue.submit(KEY, sleep.command),
      queue.submit(KEY, close.command),
      queue.submit(KEY, secondSleep.command)
    ]
    await flush()
    expect(log).toEqual(['start sleep'])
    expect(queue.hints()).toEqual({ [KEY]: { kind: 'sleep', queuedBehind: 2 } })

    sleep.release()
    await flush()
    expect(log).toEqual(['start sleep', 'end sleep', 'start close'])
    expect(queue.hints()).toEqual({ [KEY]: { kind: 'close', queuedBehind: 1 } })
    close.release()
    await flush()
    secondSleep.release()
    expect(await Promise.all(replies)).toEqual(['slept', 'closed', 'slept-2'])
    expect(log).toEqual([
      'start sleep',
      'end sleep',
      'start close',
      'end close',
      'start sleep-2',
      'end sleep-2'
    ])
    expect(queue.hints()).toEqual({})
  })

  it('delete cancels what has not started and waits for what has', async () => {
    const queue = new WorkspaceLifecycleQueue()
    const log: string[] = []
    const sleep = gated(log, 'sleep', 'sleep', 'slept')
    const wake = gated(log, 'wake', 'wake', 'woken')
    const remove = gated(log, 'delete', 'delete', 'deleted', deleteOptions('normal'))
    const sleeping = queue.submit(KEY, sleep.command)
    const waking = queue.submit(KEY, wake.command)
    await flush()
    const deleting = queue.submit(KEY, remove.command)
    expect(queue.hints()).toEqual({ [KEY]: { kind: 'delete', queuedBehind: 0 } })
    await expect(waking).rejects.toThrow(WORKSPACE_DELETED_ERROR)
    await expect(queue.submit(KEY, wake.command)).rejects.toThrow(WORKSPACE_DELETED_ERROR)
    expect(log).toEqual(['start sleep'])

    sleep.release()
    await flush()
    expect(log).toEqual(['start sleep', 'end sleep', 'start delete'])
    remove.release()
    expect(await sleeping).toBe('slept')
    expect(await deleting).toBe('deleted')
    expect(log).not.toContain('start wake')
  })

  it('joins a second delete with the same options, and refuses one with different options', async () => {
    const queue = new WorkspaceLifecycleQueue()
    const log: string[] = []
    const remove = gated(log, 'delete', 'delete', 'deleted', deleteOptions('normal'))
    const first = queue.submit(KEY, remove.command)
    const second = queue.submit(
      KEY,
      gated(log, 'delete-2', 'delete', 'other', deleteOptions('normal')).command
    )
    await expect(
      queue.submit(KEY, gated(log, 'delete-3', 'delete', 'x', deleteOptions('hooks')).command)
    ).rejects.toThrow('Worktree deletion already in progress: repo-1::/wt')
    remove.release()
    expect(await Promise.all([first, second])).toEqual(['deleted', 'deleted'])
    expect(log).toEqual(['start delete', 'end delete'])
  })

  it('does not let a second forced caller-first delete cancel an already-queued forced delete', async () => {
    const queue = new WorkspaceLifecycleQueue()
    const runtime = {
      parts: {
        queries: { listTerminals: async () => [] },
        workspaces: { workspaceLifecycle: queue }
      }
    }
    const target = { id: 'repo-1::/wt', repoId: 'repo-1', path: '/wt' }
    const log: string[] = []
    const sleep = gated(log, 'sleep', 'sleep', 'slept')
    const sleeping = queue.submit(KEY, sleep.command)
    await flush()

    const first = queueWorkspaceDelete(
      runtime,
      `id:${target.id}`,
      'local',
      { allowUnverifiedPtyStop: true, replyBeforeCallerStop: true },
      async () => target,
      async () => {
        log.push('first-delete')
        return 'first'
      }
    )
    const second = queueWorkspaceDelete(
      runtime,
      `id:${target.id}`,
      'local',
      { allowUnverifiedPtyStop: true, replyBeforeCallerStop: true },
      async () => target,
      async () => {
        log.push('second-delete')
        return 'second'
      }
    )

    await expect(second).rejects.toThrow('Worktree deletion already in progress: repo-1::/wt')
    sleep.release()
    await expect(sleeping).resolves.toBe('slept')
    await expect(first).resolves.toBe('first')
    expect(log).toEqual(['start sleep', 'end sleep', 'first-delete'])
  })

  it('pauses on an unconfirmed outcome; re-observes when the owner answers, never replaying it', async () => {
    const { queue, retry } = manualRetryQueue()
    const log: string[] = []
    let reachable = false
    const sleep: LifecycleCommand<{ postStopVerified: boolean }> = {
      kind: 'sleep',
      run: async () => {
        log.push('sleep')
        return { postStopVerified: reachable }
      },
      outcome: (result) => (result.postStopVerified ? 'settled' : 'unverifiable'),
      observe: async () => {
        log.push('observe')
        if (!reachable) {
          throw new Error('terminal_liveness_unavailable')
        }
      }
    }
    // Return the unconfirmed result but preserve observed state while paused.
    expect(await queue.submit(KEY, sleep)).toEqual({ postStopVerified: false })
    expect(queue.pausedKeys().includes(KEY)).toBe(true)
    expect(queue.hints()).toEqual({ [KEY]: { kind: 'sleep', queuedBehind: 0, paused: true } })

    const woke: string[] = []
    const waking = queue.submit(KEY, {
      kind: 'wake',
      run: async () => {
        woke.push('wake')
        return 'woken'
      }
    })
    await flush()
    expect(log).toEqual(['sleep', 'observe'])
    expect(woke).toEqual([])
    expect(queue.hints()).toEqual({ [KEY]: { kind: 'wake', queuedBehind: 0, paused: true } })

    retry()
    await flush()
    expect(log).toEqual(['sleep', 'observe', 'observe'])
    reachable = true
    retry()
    expect(await waking).toBe('woken')
    expect(log).toEqual(['sleep', 'observe', 'observe', 'observe'])
    expect(queue.pausedKeys().includes(KEY)).toBe(false)
    expect(queue.hints()).toEqual({})
  })

  it('acknowledges a delete issued while paused and runs it once the owner answers', async () => {
    const { queue, retry } = manualRetryQueue()
    const log: string[] = []
    let reachable = false
    await queue.submit(KEY, {
      kind: 'sleep',
      run: async () => false,
      outcome: () => 'unverifiable',
      observe: async () => {
        if (!reachable) {
          throw new Error('lost')
        }
      }
    })
    const deleting = queue.submit(KEY, {
      kind: 'delete',
      run: async () => {
        log.push('delete')
        return 'deleted'
      },
      ...deleteOptions('normal')
    })
    await flush()
    expect(queue.hints()).toEqual({ [KEY]: { kind: 'delete', queuedBehind: 0, paused: true } })
    expect(log).toEqual([])
    reachable = true
    retry()
    expect(await deleting).toBe('deleted')
    expect(queue.pausedKeys().includes(KEY)).toBe(false)
  })

  it('runs a forced delete past the pause at once, in place of an unforced one waiting', async () => {
    const { queue } = manualRetryQueue()
    const log: string[] = []
    await queue.submit(KEY, {
      kind: 'sleep',
      run: async () => false,
      outcome: () => 'unverifiable',
      observe: () => new Promise<void>(() => {})
    })
    const waiting = queue.submit(KEY, {
      kind: 'delete',
      run: async () => 'unforced',
      ...deleteOptions('normal')
    })
    await flush()
    const forced = queue.submit(KEY, {
      kind: 'delete',
      run: async () => {
        log.push('forced')
        return 'deleted'
      },
      ...deleteOptions('force', true)
    })
    await expect(waiting).rejects.toThrow(WORKSPACE_DELETED_ERROR)
    expect(await forced).toBe('deleted')
    expect(log).toEqual(['forced'])
    expect(queue.pausedKeys().includes(KEY)).toBe(false)
  })

  it('runs a bypassPause command past a paused queue and clears only a recovered sleep', async () => {
    const { queue } = manualRetryQueue()
    const log: string[] = []
    await queue.submit(KEY, {
      kind: 'sleep',
      sleepScope: KEY,
      run: async () => false,
      outcome: () => 'unverifiable',
      observe: () => new Promise<void>(() => {})
    })
    const waking = queue.submit(KEY, {
      kind: 'wake',
      run: async () => {
        log.push('wake')
        return 'woken'
      }
    })
    await flush()
    expect(log).toEqual([])
    expect(queue.pausedKeys()).toEqual([KEY])

    const recovered = await queue.submit(KEY, {
      kind: 'sleep',
      sleepScope: KEY,
      bypassPause: true,
      outcome: () => 'recovered',
      run: async () => {
        log.push('host-gone-sleep')
        return true
      }
    })
    expect(recovered).toBe(true)
    expect(await waking).toBe('woken')
    expect(log).toEqual(['host-gone-sleep', 'wake'])
    expect(queue.pausedKeys()).toEqual([])
  })

  it('keeps a late-resolving command behind a queued bypassPause recovery while paused', async () => {
    const { queue } = manualRetryQueue()
    const log: string[] = []
    await queue.submit(KEY, {
      kind: 'sleep',
      sleepScope: KEY,
      run: async () => false,
      outcome: () => 'unverifiable',
      observe: () => new Promise<void>(() => {})
    })
    const lookup = deferred<string>()
    const resolvedWake = queue.submitResolving(() => lookup.promise, {
      kind: 'wake',
      run: async () => {
        log.push('late-wake')
        return 'woken'
      }
    })
    const bypass = queue.submit(KEY, {
      kind: 'sleep',
      sleepScope: KEY,
      bypassPause: true,
      outcome: () => 'recovered',
      run: async () => {
        log.push('bypass')
        return 'slept'
      }
    })
    lookup.resolve(KEY)
    expect(await bypass).toBe('slept')
    expect(await resolvedWake).toBe('woken')
    expect(log).toEqual(['bypass', 'late-wake'])
  })

  it('promotes a recovery queued before the pause without running the queued wake first', async () => {
    const queue = new WorkspaceLifecycleQueue()
    const log: string[] = []
    const gate = deferred()
    const sleep = gated(log, 'sleep', 'sleep', false, {
      sleepScope: KEY,
      outcome: () => 'unverifiable',
      observe: () => gate.promise
    })
    const running = queue.submit(KEY, sleep.command)
    const wake = queue.submit(KEY, { kind: 'wake', run: async () => log.push('wake') })
    const recovery = queue.submit(KEY, {
      kind: 'sleep',
      sleepScope: KEY,
      bypassPause: true,
      run: async () => log.push('recover'),
      outcome: () => 'recovered'
    })
    sleep.release()
    await running
    // An immediate owner reply makes both paths settle, so wrong ordering fails without a timeout.
    gate.resolve()
    await Promise.all([wake, recovery])
    expect(log).toEqual(['start sleep', 'end sleep', 'recover', 'wake'])
  })

  it('keeps the original hold through a failed recovery, including during membership refresh', async () => {
    const queue = new WorkspaceLifecycleQueue()
    const observed = deferred()
    const fresh = deferred()
    const log: string[] = []
    queue.setMembership((done) => {
      observed.resolve()
      void fresh.promise.then(done)
    })
    await queue.submit(KEY, {
      kind: 'sleep',
      sleepScope: KEY,
      run: async () => false,
      outcome: () => 'unverifiable',
      observe: async () => {}
    })
    const wake = queue.submit(KEY, { kind: 'wake', run: async () => log.push('wake') })
    await observed.promise
    const recovery = queue.submit(KEY, {
      kind: 'sleep',
      sleepScope: KEY,
      bypassPause: true,
      run: async () => log.push('refused')
    })
    await recovery
    expect(queue.pausedKeys()).toEqual([KEY])
    fresh.resolve()
    await wake
    expect(log).toEqual(['refused', 'wake'])
  })

  it('keeps a wake behind a pinned delete whose Git lookup is pending', async () => {
    const queue = new WorkspaceLifecycleQueue()
    const lookup = deferred()
    const checkout = {
      id: 'repo-1::/wt',
      repoId: 'repo-1',
      path: '/wt'
    }
    const removal = queueWorkspaceDelete(
      {
        parts: {
          queries: { listTerminals: async () => [] },
          workspaces: { workspaceLifecycle: queue }
        }
      },
      'id:repo-1::/wt/',
      'local',
      {},
      async () => {
        await lookup.promise
        return checkout
      },
      async (resolved) => resolved.id
    )
    try {
      await expect(
        queue.submit(workspaceLifecycleKey('local', checkout.id), {
          kind: 'wake',
          run: async () => 'woken'
        })
      ).rejects.toThrow(WORKSPACE_DELETED_ERROR)
    } finally {
      lookup.resolve()
    }
    await expect(removal).resolves.toBe(checkout.id)
  })
})

describe('WorkspaceLifecycleQueue creates', () => {
  it('frees the workspace queue when a create closes after a retry took over its id', async () => {
    const queue = new WorkspaceLifecycleQueue()
    const first = queue.openCreate({ creationId: 'c1', repoId: 'repo-1', keyOf: () => KEY })
    first.named('repo-1::/wt')
    const retry = queue.openCreate({ creationId: 'c1', repoId: 'repo-1', keyOf: () => KEY })
    const sleeping = queue.submit(KEY, { kind: 'sleep', run: async () => 'slept' })
    first.close()
    expect(await sleeping).toBe('slept')
    retry.close()
  })

  it('lets a delete cancel what waits behind a create and run once the create ends', async () => {
    const queue = new WorkspaceLifecycleQueue()
    const log: string[] = []
    const creation = queue.openCreate({ creationId: 'c1', repoId: 'repo-1', keyOf: () => KEY })
    creation.named('repo-1::/wt')
    const sleeping = queue.submit(KEY, gated(log, 'sleep', 'sleep', 'slept').command)
    const remove = gated(log, 'delete', 'delete', 'deleted')
    const deleting = queue.submit(KEY, remove.command)
    await expect(sleeping).rejects.toThrow(WORKSPACE_DELETED_ERROR)
    await flush()
    expect(log).toEqual([])
    creation.close()
    await flush()
    expect(log).toEqual(['start delete'])
    remove.release()
    expect(await deleting).toBe('deleted')
  })
})

describe('WorkspaceLifecycleQueue create fencing', () => {
  it('never puts a new create behind the previous occupant’s delete', async () => {
    const queue = new WorkspaceLifecycleQueue()
    const log: string[] = []
    const sleep = gated(log, 'sleep', 'sleep', 'slept')
    void queue.submit(KEY, sleep.command)
    const deleting = queue.submit(KEY, gated(log, 'delete', 'delete', 'deleted').command)
    const creation = queue.openCreate({ creationId: 'c1', repoId: 'repo-1', keyOf: () => KEY })
    creation.named('repo-1::/wt')
    // The delete still waits on the sleep alone; the create is not one of its commands.
    expect(queue.hints()).toEqual({ [KEY]: { kind: 'delete', queuedBehind: 0 } })
    creation.close()
    sleep.release()
    await flush()
    expect(log).toEqual(['start sleep', 'end sleep', 'start delete'])
    void deleting
  })
})
