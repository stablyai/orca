import { describe, expect, it, vi } from 'vitest'
import type { CodexAppServerConnection } from '../codex-app-server-connection-types'
import { buildProcessIndex } from '../../../memory/process-index'
import { cancelCodexAcquisitionAttempt } from '../../structured/acquisition/codex-structured-acquisition-lifecycle'
import { codexConnectionOpener } from '../../structured/acquisition/codex-structured-connection-opener'
import { createCodexAcquisitionAttempt } from '../../structured/session-lifecycle/codex-structured-session-state'
import { CODEX_SHARED_SERVER_MEMORY_CEILING_BYTES } from './codex-shared-server-memory-ceiling'
import type { CodexSharedServer } from './codex-shared-server'
import { CodexSharedServerPool } from './codex-shared-server-pool'
import { chat, launch } from './codex-shared-server-pool-fixture'

type PoolInternals = {
  ceiling: {
    lastSampleAt: number
    sample: (index: ReturnType<typeof buildProcessIndex>) => Promise<void>
  }
  servers: Map<string, CodexSharedServer[]>
  credits: { waiters: Map<string, Set<() => void>> }
}

const openOpts = (sessionId: string, signal?: AbortSignal) => ({
  sessionId,
  skillRoots: [] as const,
  codexVersion: '0.172.0',
  ...(signal ? { signal } : {})
})

function createPoolHarness() {
  let spawns = 0
  const pids: number[] = []
  const exits: ((tree?: 'exited' | 'unverifiable', deferredReap?: boolean) => () => void)[] = []
  const pool = new CodexSharedServerPool(async (_launch, handlers = {}) => {
    spawns += 1
    const pid = 5000 + spawns
    pids.push(pid)
    let closed = false
    let closeResult: CodexAppServerConnection['closeResult'] = null
    let resolveReap: (() => void) | null = null
    let reapPromise: Promise<boolean> | null = null
    const exitNow = (tree: 'exited' | 'unverifiable' = 'exited', deferredReap = false) => {
      if (deferredReap) {
        reapPromise = new Promise<boolean>((resolve) => {
          resolveReap = () => {
            closeResult = { root: 'exited', tree }
            resolve(tree === 'exited')
          }
        })
      } else {
        closeResult = { root: 'exited', tree }
      }
      if (!closed) {
        closed = true
        handlers.onClose?.(new Error('exited'))
        handlers.onExit?.(new Error('exited'), { expected: true })
      }
      return () => resolveReap?.()
    }
    exits.push(exitNow)
    return {
      pid,
      get closed() {
        return closed
      },
      get closeResult() {
        return closeResult
      },
      request: async () => ({}),
      notify: () => {},
      respond: () => {},
      respondWithError: () => {},
      close: async () => (reapPromise ? await reapPromise : closeResult?.tree === 'exited')
    }
  })

  // Prevent open() from firing an async host `ps` sweep that races deterministic sample() calls.
  ;(pool as unknown as PoolInternals).ceiling.lastSampleAt = Number.POSITIVE_INFINITY

  const sampleOverMemoryCeiling = async (overPids: readonly number[]) => {
    const index = buildProcessIndex(
      overPids.map((pid) => ({
        pid,
        ppid: 1,
        cpu: 0,
        memory: CODEX_SHARED_SERVER_MEMORY_CEILING_BYTES + 1024,
        name: 'codex'
      })),
      null,
      'rss'
    )
    await (pool as unknown as PoolInternals).ceiling.sample(index)
  }

  const trackedServers = (): CodexSharedServer[] =>
    [...(pool as unknown as PoolInternals).servers.values()].flat()

  return {
    pool,
    pids,
    exits,
    getSpawns: () => spawns,
    sampleOverMemoryCeiling,
    trackedServers
  }
}

describe('CodexSharedServerPool recovery-scoped generation cap', () => {
  it('permits a 3rd chat to spawn a fresh server when two healthy servers are drained only by the 1.5 GiB memory ceiling', async () => {
    const h = createPoolHarness()

    const c1 = await h.pool.open(launch(), chat().handlers, openOpts('mem-1'))
    expect(h.getSpawns()).toBe(1)
    await h.sampleOverMemoryCeiling([h.pids[0]!])

    const c2 = await h.pool.open(launch(), chat().handlers, openOpts('mem-2'))
    expect(h.getSpawns()).toBe(2)
    await h.sampleOverMemoryCeiling([h.pids[0]!, h.pids[1]!])

    expect(c1.closed).toBe(false)
    expect(c2.closed).toBe(false)
    expect(h.trackedServers().every((server) => server.draining)).toBe(true)
    expect(h.trackedServers().every((server) => !server.retirement.isRecoveryGeneration)).toBe(true)

    const c3 = await h.pool.open(launch(), chat().handlers, openOpts('mem-3'))
    expect(c3.closed).toBe(false)
    expect(h.getSpawns()).toBe(3)
  })

  it('blocks a 3rd open behind two quarantined recovery generations, cleans up canceled waiter listeners, and wakes a surviving waiter once', async () => {
    const h = createPoolHarness()

    const a1 = await h.pool.open(launch(), chat().handlers, openOpts('q1-a'))
    const b1 = await h.pool.open(launch(), chat().handlers, openOpts('q1-b'))
    b1.sharedRecovery?.setProtectedWorkload(() => true)
    a1.sharedRecovery?.quarantine(() => true)
    expect(h.getSpawns()).toBe(1)

    const a2 = await h.pool.open(launch(), chat().handlers, openOpts('q2-a'))
    const b2 = await h.pool.open(launch(), chat().handlers, openOpts('q2-b'))
    b2.sharedRecovery?.setProtectedWorkload(() => true)
    a2.sharedRecovery?.quarantine(() => true)
    expect(h.getSpawns()).toBe(2)

    const ac = new AbortController()
    const removeSpy = vi.spyOn(ac.signal, 'removeEventListener')
    const blocked = h.pool.open(launch(), chat().handlers, openOpts('q3-aborted', ac.signal))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(h.getSpawns()).toBe(2)

    ac.abort(new Error('aborted while waiting on recovery cap'))
    await expect(blocked).rejects.toThrow('aborted while waiting on recovery cap')
    expect(removeSpy).toHaveBeenCalledWith('abort', expect.any(Function))
    expect(h.getSpawns()).toBe(2)

    let wakeCount = 0
    const waiting = h.pool.open(launch(), chat().handlers, openOpts('q4-woken')).then((conn) => {
      wakeCount += 1
      return conn
    })
    await Promise.resolve()
    expect(wakeCount).toBe(0)

    a1.sharedRecovery?.clearQuarantine()
    await waiting
    expect(wakeCount).toBe(1)
    expect(h.getSpawns()).toBe(3)
  })

  it('holds a recovery credit until physical process settlement (treeSettled) completes', async () => {
    const h = createPoolHarness()

    const a1 = await h.pool.open(launch(), chat().handlers, openOpts('settle-1a'))
    const b1 = await h.pool.open(launch(), chat().handlers, openOpts('settle-1b'))
    b1.sharedRecovery?.setProtectedWorkload(() => true)
    a1.sharedRecovery?.quarantine(() => true)

    const a2 = await h.pool.open(launch(), chat().handlers, openOpts('settle-2a'))
    const b2 = await h.pool.open(launch(), chat().handlers, openOpts('settle-2b'))
    b2.sharedRecovery?.setProtectedWorkload(() => true)
    a2.sharedRecovery?.quarantine(() => true)
    expect(h.getSpawns()).toBe(2)

    let opened = false
    const waiting = h.pool.open(launch(), chat().handlers, openOpts('settle-3')).then((conn) => {
      opened = true
      return conn
    })
    await Promise.resolve()
    expect(opened).toBe(false)

    // Exit server 2 with deferred reap: credit stays held until physical tree settlement finishes.
    const finishReap = h.exits[1]!('exited', true)
    await Promise.resolve()
    await Promise.resolve()
    expect(opened).toBe(false)
    expect(h.getSpawns()).toBe(2)

    finishReap()
    await waiting
    expect(opened).toBe(true)
    expect(h.getSpawns()).toBe(3)
  })

  it('cannot bypass the recovery cap or admit new work to a recovery generation by toggling draining', async () => {
    const h = createPoolHarness()

    const a1 = await h.pool.open(launch(), chat().handlers, openOpts('toggle-1a'))
    const b1 = await h.pool.open(launch(), chat().handlers, openOpts('toggle-1b'))
    b1.sharedRecovery?.setProtectedWorkload(() => true)
    a1.sharedRecovery?.quarantine(() => true)

    const a2 = await h.pool.open(launch(), chat().handlers, openOpts('toggle-2a'))
    const b2 = await h.pool.open(launch(), chat().handlers, openOpts('toggle-2b'))
    b2.sharedRecovery?.setProtectedWorkload(() => true)
    a2.sharedRecovery?.quarantine(() => true)
    expect(h.getSpawns()).toBe(2)

    for (const server of h.trackedServers()) {
      server.draining = false
    }

    const ac = new AbortController()
    const blocked = h.pool.open(launch(), chat().handlers, openOpts('toggle-3', ac.signal))
    await Promise.resolve()
    expect(h.getSpawns()).toBe(2)
    for (const server of h.trackedServers()) {
      expect(server.leases.size).toBe(2)
    }

    ac.abort(new Error('still blocked after draining toggle'))
    await expect(blocked).rejects.toThrow('still blocked after draining toggle')
    expect(h.getSpawns()).toBe(2)
  })

  for (const count of [100, 1_000]) {
    it(`codexConnectionOpener forwards startup.signal and attempt cancellation for N=${count} credit waiters with 0 retained waiters`, async () => {
      const h = createPoolHarness()

      const a1 = await h.pool.open(launch(), chat().handlers, openOpts(`cap-${count}-1a`))
      const b1 = await h.pool.open(launch(), chat().handlers, openOpts(`cap-${count}-1b`))
      b1.sharedRecovery?.setProtectedWorkload(() => true)
      a1.sharedRecovery?.quarantine(() => true)

      const a2 = await h.pool.open(launch(), chat().handlers, openOpts(`cap-${count}-2a`))
      const b2 = await h.pool.open(launch(), chat().handlers, openOpts(`cap-${count}-2b`))
      b2.sharedRecovery?.setProtectedWorkload(() => true)
      a2.sharedRecovery?.quarantine(() => true)
      expect(h.getSpawns()).toBe(2)

      const opens: Promise<unknown>[] = []
      const signalControllers: AbortController[] = []
      const attempts: ReturnType<typeof createCodexAcquisitionAttempt>[] = []

      for (let i = 0; i < count; i += 1) {
        const sessionId = `opener-wait-${count}-${i}`
        const ac = new AbortController()
        const attempt = createCodexAcquisitionAttempt()
        const open = codexConnectionOpener(
          { sharedServers: () => true },
          sessionId,
          { codexVersion: '0.172.0' },
          { attempt, signal: ac.signal },
          'darwin',
          () => h.pool
        )
        const pending = open(launch(), chat().handlers).then(
          () => 'opened',
          (error: unknown) => {
            attempt.finish()
            return error instanceof Error ? error.message : String(error)
          }
        )
        opens.push(pending)
        if (i % 2 === 0) {
          signalControllers.push(ac)
        } else {
          attempts.push(attempt)
        }
      }

      // Let all N opens reach the generation-cap credit wait.
      const waitersMap = (h.pool as unknown as PoolInternals).credits.waiters
      await vi.waitFor(() => {
        const totalWaiting = [...waitersMap.values()].reduce((sum, set) => sum + set.size, 0)
        expect(totalWaiting).toBe(count)
      })

      for (const ac of signalControllers) {
        ac.abort(new Error('startup signal aborted'))
      }
      const cancels = attempts.map((attempt) => cancelCodexAcquisitionAttempt(attempt))

      const results = await Promise.all(opens)
      await Promise.all(cancels)
      expect(results.every((value) => value !== 'opened')).toBe(true)
      expect(waitersMap.size).toBe(0)
      expect(h.getSpawns()).toBe(2)
    })
  }
})
