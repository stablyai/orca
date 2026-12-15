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

  it('keeps separate workspaces apart, including one id on two hosts', async () => {
    const queue = new WorkspaceLifecycleQueue()
    const log: string[] = []
    const local = gated(log, 'local', 'sleep', 1)
    const ssh = gated(log, 'ssh', 'sleep', 2)
    void queue.submit(KEY, local.command)
    void queue.submit('ssh:box|repo-1::/wt', ssh.command)
    await flush()
    expect(log).toEqual(['start local', 'start ssh'])
    local.release()
    ssh.release()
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

  it('refuses a duplicate caller-first delete instead of coalescing away its callback', async () => {
    const queue = new WorkspaceLifecycleQueue()
    const runtime = { workspaceLifecycle: queue, listTerminals: async () => [] }
    const target = { id: 'repo-1::/wt', repoId: 'repo-1', path: '/wt' }
    const gate = deferred<string>()

    const first = queueWorkspaceDelete(
      runtime,
      `id:${target.id}`,
      'local',
      { replyBeforeCallerStop: true },
      async () => target,
      () => gate.promise
    )
    const second = queueWorkspaceDelete(
      runtime,
      `id:${target.id}`,
      'local',
      { replyBeforeCallerStop: true },
      async () => target,
      async () => 'second'
    )

    await expect(second).rejects.toThrow('Worktree deletion already in progress: repo-1::/wt')
    gate.resolve('first')
    await expect(first).resolves.toBe('first')
  })

  it('does not let a second forced caller-first delete cancel an already-queued forced delete', async () => {
    const queue = new WorkspaceLifecycleQueue()
    const runtime = { workspaceLifecycle: queue, listTerminals: async () => [] }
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

  it('notifies onPausedWait once per parked command when paused before or after admission', async () => {
    const { queue, retry } = manualRetryQueue()
    let reachable = false
    const hold = deferred()
    let parkedAfter = 0
    let parkedBefore = 0

    const head = queue.submit(KEY, {
      kind: 'sleep',
      run: () => hold.promise,
      outcome: () => 'unverifiable',
      observe: async () => {
        if (!reachable) {
          throw new Error('lost')
        }
      }
    })
    const queuedBeforePause = queue.submit(KEY, {
      kind: 'sleep',
      onPausedWait: () => {
        parkedAfter += 1
      },
      run: async () => 'after'
    })

    hold.resolve()
    await head
    await flush()
    expect(parkedAfter).toBe(1)

    // Retry while still unreachable: onPausedWait does not fire a second time.
    retry()
    await flush()
    expect(parkedAfter).toBe(1)

    const queuedWhilePaused = queue.submit(KEY, {
      kind: 'sleep',
      onPausedWait: () => {
        parkedBefore += 1
      },
      run: async () => 'before'
    })
    await flush()
    expect(parkedBefore).toBe(1)

    reachable = true
    retry()
    expect(await Promise.all([queuedBeforePause, queuedWhilePaused])).toEqual(['after', 'before'])
  })

  it('notifies all queued waiters on pause transition and isolates throwing onPausedWait hooks', async () => {
    const { queue, retry } = manualRetryQueue()
    let reachable = false
    const hold = deferred()
    let firstNotified = 0
    let secondNotified = 0

    const head = queue.submit(KEY, {
      kind: 'sleep',
      run: () => hold.promise,
      outcome: () => 'unverifiable',
      observe: async () => {
        if (!reachable) {
          throw new Error('lost')
        }
      }
    })
    const first = queue.submit(KEY, {
      kind: 'wake',
      onPausedWait: () => {
        firstNotified += 1
        throw new Error('boom_on_transition')
      },
      run: async () => 'first'
    })
    const second = queue.submit(KEY, {
      kind: 'sleep',
      onPausedWait: () => {
        secondNotified += 1
      },
      run: async () => 'second'
    })

    hold.resolve()
    await head
    await flush()
    expect(firstNotified).toBe(1)
    expect(secondNotified).toBe(1)

    // Throwing at admission while already paused must not throw synchronously or break drain.
    const third = queue.submit(KEY, {
      kind: 'sleep',
      onPausedWait: () => {
        throw new Error('boom_at_admission')
      },
      run: async () => 'third'
    })
    await flush()

    reachable = true
    retry()
    expect(await Promise.all([first, second, third])).toEqual(['first', 'second', 'third'])
  })

  // CHANGED: Cover rejected pause notifications from both queue paths.
  it('contains rejected onPausedWait promises at pause transition and admission', async () => {
    const queue = new WorkspaceLifecycleQueue()
    const hold = deferred()
    const observation = deferred()
    const notified: string[] = []
    const unhandled: unknown[] = []
    const recordUnhandled = (reason: unknown) => unhandled.push(reason)
    process.on('unhandledRejection', recordUnhandled)
    try {
      const head = queue.submit(KEY, {
        kind: 'sleep',
        run: () => hold.promise,
        outcome: () => 'unverifiable',
        observe: () => observation.promise
      })
      const queuedBeforePause = queue.submit(KEY, {
        kind: 'wake',
        onPausedWait: async () => {
          notified.push('transition')
          throw new Error('pause transition notification rejected')
        },
        run: async () => 'woken'
      })
      hold.resolve()
      await head
      expect(notified).toEqual(['transition'])

      const queuedWhilePaused = queue.submit(KEY, {
        kind: 'sleep',
        onPausedWait: async () => {
          notified.push('admission')
          throw new Error('paused admission notification rejected')
        },
        run: async () => 'slept'
      })
      expect(notified).toEqual(['transition', 'admission'])

      await flush()
      observation.resolve()
      expect(await Promise.all([queuedBeforePause, queuedWhilePaused])).toEqual(['woken', 'slept'])
      expect(unhandled).toEqual([])
    } finally {
      observation.resolve()
      process.off('unhandledRejection', recordUnhandled)
    }
  })

  it('starts commands in arrival order even when an earlier one is still looking up its workspace', async () => {
    const queue = new WorkspaceLifecycleQueue()
    const log: string[] = []
    const lookup = deferred<string | null>()
    const first = queue.submitResolving(() => lookup.promise, {
      kind: 'sleep',
      run: async () => {
        log.push('sleep (by name)')
        return 'slept'
      }
    })
    const second = queue.submit(KEY, {
      kind: 'wake',
      run: async () => {
        log.push('wake (by id)')
        return 'woken'
      }
    })
    await flush()
    expect(log).toEqual([])
    lookup.resolve(KEY)
    expect(await Promise.all([first, second])).toEqual(['slept', 'woken'])
    expect(log).toEqual(['sleep (by name)', 'wake (by id)'])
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
      { workspaceLifecycle: queue, listTerminals: async () => [] },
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

  it('lets a lookup stuck on a dead host hold another workspace only briefly', async () => {
    let clock = 0
    const queue = new WorkspaceLifecycleQueue(
      async (ms) => {
        clock += ms
      },
      () => clock
    )
    void queue.submitResolving(() => new Promise<string | null>(() => {}), {
      kind: 'sleep',
      run: async () => 'never'
    })
    const other = queue.submit('ssh:other|r::/w', { kind: 'wake', run: async () => 'woken' })
    expect(await other).toBe('woken')
    expect(clock).toBe(500)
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

  it('binds to the workspace once named, so commands on the Creating row wait behind it', async () => {
    const queue = new WorkspaceLifecycleQueue()
    const log: string[] = []
    const creation = queue.openCreate({ creationId: 'c1', repoId: 'repo-1', keyOf: () => KEY })
    creation.named('repo-1::/wt')
    expect(queue.hints()).toEqual({ [KEY]: { kind: 'create', queuedBehind: 0 } })
    const sleep = gated(log, 'sleep', 'sleep', 'slept')
    const sleeping = queue.submit(KEY, sleep.command)
    await flush()
    expect(log).toEqual([])
    expect(queue.hints()).toEqual({ [KEY]: { kind: 'create', queuedBehind: 1 } })
    creation.close()
    await flush()
    expect(log).toEqual(['start sleep'])
    sleep.release()
    expect(await sleeping).toBe('slept')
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

describe('WorkspaceLifecycleQueue membership', () => {
  function listing() {
    const waiters: (() => void)[] = []
    return {
      membership: (done: () => void) => waiters.push(done),
      applyFreshScan: () => waiters.splice(0).forEach((done) => done())
    }
  }

  it('holds a finished create’s hint until a fresh listing, then drops it in that revision', () => {
    const queue = new WorkspaceLifecycleQueue()
    const rows = listing()
    queue.setMembership(rows.membership)
    const creation = queue.openCreate({ creationId: 'c1', repoId: 'repo-1', keyOf: () => KEY })
    creation.named('repo-1::/wt')
    creation.close()
    // A scan started before creation ended cannot retire the creation row.
    expect(queue.creationsSnapshot().creations).toEqual({
      c1: { repoId: 'repo-1', worktreeId: 'repo-1::/wt' }
    })
    expect(queue.hints()).toEqual({ [KEY]: { kind: 'create', queuedBehind: 0 } })
    const bumps: number[] = []
    queue.revision.onChange(() => bumps.push(queue.revision.value))
    rows.applyFreshScan()
    expect(queue.creationsSnapshot().creations).toEqual({})
    expect(queue.hints()).toEqual({})
    // Publish membership and creation changes together in one revision.
    expect(bumps).toHaveLength(1)
  })
})
