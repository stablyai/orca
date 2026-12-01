import { describe, expect, it } from 'vitest'
import type { CodexAppServerConnection } from '../codex-app-server-connection-types'
import { buildProcessIndex } from '../../../memory/process-index'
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
  const exits: ((tree?: 'exited' | 'unverifiable') => void)[] = []
  const pool = new CodexSharedServerPool(async (_launch, handlers = {}) => {
    spawns += 1
    const pid = 5000 + spawns
    pids.push(pid)
    let closed = false
    let closeResult: CodexAppServerConnection['closeResult'] = null
    const exitNow = (tree: 'exited' | 'unverifiable' = 'exited') => {
      closeResult = { root: 'exited', tree }
      if (!closed) {
        closed = true
        handlers.onClose?.(new Error('exited'))
        handlers.onExit?.(new Error('exited'), { expected: true })
      }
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
      close: async () => closeResult?.tree === 'exited'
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

    // Both memory-drained servers still hold idle attached leases, but neither is in recovery.
    expect(c1.closed).toBe(false)
    expect(c2.closed).toBe(false)
    expect(h.trackedServers().every((server) => server.draining)).toBe(true)
    expect(h.trackedServers().every((server) => !server.retirement.isRecoveryGeneration)).toBe(true)

    // Opening a 3rd chat preserves memory rotation and spawns a fresh server cleanly.
    const c3 = await h.pool.open(launch(), chat().handlers, openOpts('mem-3'))
    expect(c3.closed).toBe(false)
    expect(h.getSpawns()).toBe(3)
  })

  it('blocks a 3rd open behind two quarantined recovery generations and releases canceled waiters without spawning', async () => {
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
    const blocked = h.pool.open(launch(), chat().handlers, openOpts('q3-aborted', ac.signal))
    await Promise.resolve()
    expect(h.getSpawns()).toBe(2)

    ac.abort(new Error('aborted while waiting on recovery cap'))
    await expect(blocked).rejects.toThrow('aborted while waiting on recovery cap')
    expect(h.getSpawns()).toBe(2)

    // Clearing quarantine on generation 1 naturally wakes a waiting open.
    let resolved = false
    const waiting = h.pool.open(launch(), chat().handlers, openOpts('q4-woken')).then((conn) => {
      resolved = true
      return conn
    })
    await Promise.resolve()
    expect(resolved).toBe(false)

    a1.sharedRecovery?.clearQuarantine()
    await waiting
    expect(resolved).toBe(true)
    expect(h.getSpawns()).toBe(3)
  })

  it('charges a memory-drained server to the recovery cap once a lease on it quarantines', async () => {
    const h = createPoolHarness()

    // Server 1 drains via the 1.5 GiB memory ceiling (healthy, not charged yet).
    const m1 = await h.pool.open(launch(), chat().handlers, openOpts('mix-1a'))
    const m1Sibling = await h.pool.open(launch(), chat().handlers, openOpts('mix-1b'))
    m1Sibling.sharedRecovery?.setProtectedWorkload(() => true)
    await h.sampleOverMemoryCeiling([h.pids[0]!])
    expect(h.getSpawns()).toBe(1)

    // Server 2 opens and quarantines (1 recovery generation).
    const r2 = await h.pool.open(launch(), chat().handlers, openOpts('mix-2a'))
    const r2Sibling = await h.pool.open(launch(), chat().handlers, openOpts('mix-2b'))
    r2Sibling.sharedRecovery?.setProtectedWorkload(() => true)
    r2.sharedRecovery?.quarantine(() => true)
    expect(h.getSpawns()).toBe(2)

    // Memory-drained server 1 now transitions into stalled recovery -> 2 recovery generations.
    m1.sharedRecovery?.quarantine(() => true)

    // A 3rd open is blocked; canceling releases it cleanly without spawning.
    const ac = new AbortController()
    const canceled = h.pool.open(launch(), chat().handlers, openOpts('mix-3-cancel', ac.signal))
    await Promise.resolve()
    expect(h.getSpawns()).toBe(2)
    ac.abort(new Error('canceled behind mixed cap'))
    await expect(canceled).rejects.toThrow('canceled behind mixed cap')
    expect(h.getSpawns()).toBe(2)

    // A 4th open waits until physical settlement of server 2 frees a recovery credit.
    let opened = false
    const waiting = h.pool.open(launch(), chat().handlers, openOpts('mix-4')).then((conn) => {
      opened = true
      return conn
    })
    await Promise.resolve()
    expect(opened).toBe(false)
    expect(h.getSpawns()).toBe(2)

    h.exits[1]!('exited')
    await waiting
    expect(opened).toBe(true)
    expect(h.getSpawns()).toBe(3)
  })

  it('cannot bypass the recovery cap or admit new work to a known-stalled server by toggling draining', async () => {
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

    // Force draining = false on both quarantined servers.
    for (const server of h.trackedServers()) {
      server.draining = false
    }

    // Must neither admit the 3rd chat to a known-stalled server nor spawn a 3rd server.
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
})
