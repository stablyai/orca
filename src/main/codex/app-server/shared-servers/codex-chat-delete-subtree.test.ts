import { describe, expect, it, vi } from 'vitest'
import type {
  CodexAppServerConnection,
  CodexAppServerConnectionHandlers
} from '../codex-app-server-connection-types'
import {
  CodexAppServerUnsupportedError,
  toCodexAppServerResponseError
} from '../codex-app-server-request-error'
import { withLostProviderOutcome } from '../../../provider-process/provider-process-exit-status'
import { CodexSharedServer } from './codex-shared-server'
import { CodexSharedServerLease } from './codex-shared-server-lease'
import { CodexSharedServerPool } from './codex-shared-server-pool'
import { CodexSharedServerTurns } from './codex-shared-server-turns'
import {
  seedRunningCodexTurns,
  stopCodexLeaseWriter,
  stopUnopenedKeptCodexChat
} from './codex-shared-server-writer-stop'
import { discoverCodexLoadedSubtree, stopCodexDedicatedSubtree } from './codex-thread-subtree-stop'
import { chat, launch, startThread } from './codex-shared-server-pool-fixture'

type FakeThread = {
  parentThreadId: string | null
  runningTurnId: string | null
  /** Whether the thread is currently loaded in Codex memory (defaults to true). */
  loaded?: boolean
  agentPath?: string
  /** Next turn started by Codex's subagent mailbox immediately after the first interrupt settles. */
  mailboxFollowUpTurnId?: string | null
  /** New child thread spawned when a specific turnId is interrupted. */
  spawnOnInterrupt?: { turnId: string; childId: string; childTurnId: string }
  /** True simulates a turn that ignores turn/interrupt (never emits turn/completed). */
  ignoreInterrupt?: boolean
}

function scriptedCodexServer(initialThreads: Record<string, FakeThread>) {
  const threads = new Map<string, FakeThread>(
    Object.entries(initialThreads).map(([id, state]) => [id, { ...state }])
  )
  const loaded = new Set<string>(
    [...threads.entries()].filter(([, state]) => state.loaded !== false).map(([id]) => id)
  )
  const requests: { method: string; params?: Record<string, unknown> }[] = []
  let handlers: CodexAppServerConnectionHandlers = {}
  let nextThread = 1
  let failLoadedList = false
  let failUnsubscribe = false

  const connection: CodexAppServerConnection = {
    pid: 6100,
    closed: false,
    closeResult: null,
    request: async (method, params, options) => {
      requests.push({ method, ...(params ? { params } : {}) })
      const threadId = typeof params?.threadId === 'string' ? params.threadId : ''
      let result: unknown = {}
      if (method === 'thread/start') {
        const id = `thread-${nextThread++}`
        threads.set(id, { parentThreadId: null, runningTurnId: null })
        loaded.add(id)
        handlers.onNotification?.('thread/started', { thread: { id } })
        result = { thread: { id } }
      } else if (method === 'thread/loaded/list') {
        if (failLoadedList) {
          throw new Error('temporary loaded-list failure')
        }
        result = { data: [...loaded], nextCursor: null }
      } else if (method === 'thread/read') {
        const entry = threads.get(threadId)
        result = {
          thread: {
            id: threadId,
            source: entry?.parentThreadId
              ? {
                  subAgent: {
                    thread_spawn: {
                      parent_thread_id: entry.parentThreadId,
                      ...(entry.agentPath ? { agent_path: entry.agentPath } : {})
                    }
                  }
                }
              : null
          }
        }
      } else if (method === 'thread/turns/list') {
        const entry = threads.get(threadId)
        result = {
          data: entry?.runningTurnId ? [{ id: entry.runningTurnId, status: 'inProgress' }] : [],
          nextCursor: null
        }
      } else if (method === 'turn/interrupt') {
        const entry = threads.get(threadId)
        const turnId = typeof params?.turnId === 'string' ? params.turnId : ''
        if (entry && entry.runningTurnId === turnId && !entry.ignoreInterrupt) {
          entry.runningTurnId = null
          handlers.onNotification?.('turn/completed', {
            threadId,
            turn: { id: turnId, status: 'interrupted' }
          })
          // Simulate Codex's collaboration mailbox starting a queued follow-up turn right after
          // the interrupted turn settles, before the next turn/started notification arrives.
          if (entry.mailboxFollowUpTurnId) {
            entry.runningTurnId = entry.mailboxFollowUpTurnId
            entry.mailboxFollowUpTurnId = null
          }
          if (entry.spawnOnInterrupt?.turnId === turnId) {
            const { childId, childTurnId } = entry.spawnOnInterrupt
            entry.spawnOnInterrupt = undefined
            threads.set(childId, { parentThreadId: threadId, runningTurnId: childTurnId })
            loaded.add(childId)
          }
        }
      } else if (method === 'thread/backgroundTerminals/list') {
        result = { data: [], nextCursor: null }
      } else if (method === 'thread/unsubscribe') {
        if (failUnsubscribe) {
          throw new Error('temporary unsubscribe failure')
        }
        loaded.delete(threadId)
        result = { status: 'unsubscribed' }
      }
      options?.onReply?.(result)
      return result
    },
    notify: () => {},
    respond: () => true,
    respondWithError: () => {},
    close: async () => true
  }

  return {
    threads,
    loaded,
    requests,
    connection,
    setFailLoadedList: (fail: boolean) => {
      failLoadedList = fail
    },
    setFailUnsubscribe: (fail: boolean) => {
      failUnsubscribe = fail
    },
    connect: async (_launch: unknown, h: CodexAppServerConnectionHandlers = {}) => {
      handlers = h
      return connection
    }
  }
}

type ServerExit = 'observed' | 'unobserved (relay lost)' | 'handed to its daemon' | 'handed off'

/** Each way a shared server ends, and whether that proves its chats' work stopped. */
const EXITS: [ServerExit, boolean][] = [
  ['observed', true],
  ['unobserved (relay lost)', false],
  ['handed to its daemon', false],
  ['handed off', false]
]

function exitServer(
  server: CodexSharedServer,
  connection: CodexAppServerConnection,
  exit: ServerExit
): void {
  // A relayed server's close reports an exited tree for every one of these.
  Object.assign(connection, {
    closeResult: { root: 'exited', tree: 'exited' },
    ...(exit === 'handed off' ? { relay: { handedOff: () => true } } : {})
  })
  server.keep.toDaemon = exit === 'handed to its daemon'
  server.exitedWith(
    withLostProviderOutcome(new Error('exited'), {
      outcomeLost: exit === 'unobserved (relay lost)'
    })
  )
}

describe('Codex chat delete subtree stop and unsubscribe', () => {
  it.each(['child', 'grandchild'])('accounts for a late %s before closing', async (depth) => {
    const fake = scriptedCodexServer({})
    const pool = new CodexSharedServerPool(
      fake.connect,
      async () => true,
      () => undefined
    )
    const a = await pool.open(launch(), chat().handlers, {
      sessionId: 'a',
      skillRoots: [],
      codexVersion: 'codex-cli 0.167.0'
    })
    const b = await pool.open(launch(), chat().handlers, {
      sessionId: 'b',
      skillRoots: [],
      codexVersion: 'codex-cli 0.167.0'
    })
    const root = await startThread(a)
    const sibling = await startThread(b)
    fake.threads.get(root)!.runningTurnId = 'root-turn'
    fake.threads.get(sibling)!.runningTurnId = 'sibling-turn'
    const request = fake.connection.request.bind(fake.connection)
    fake.connection.request = (method, params, options) => {
      if (method === 'thread/turns/list') {
        if (params?.threadId === root && !fake.threads.has('late-child')) {
          fake.threads.get(root)!.runningTurnId = null
          fake.threads.set('late-child', { parentThreadId: root, runningTurnId: 'child-turn' })
          fake.loaded.add('late-child')
        }
        if (
          depth === 'grandchild' &&
          params?.threadId === 'late-child' &&
          !fake.threads.has('late-grandchild')
        ) {
          fake.threads.get('late-child')!.runningTurnId = null
          fake.threads.set('late-grandchild', {
            parentThreadId: 'late-child',
            runningTurnId: 'grandchild-turn'
          })
          fake.loaded.add('late-grandchild')
        }
      }
      return request(method, params, options)
    }

    if (depth === 'grandchild') {
      expect(await a.close()).toBe(false)
      expect(fake.threads.get('late-grandchild')?.runningTurnId).toBe('grandchild-turn')
    }
    expect(await a.close()).toBe(true)
    const lateThread = `late-${depth}`
    expect(fake.threads.get(lateThread)?.runningTurnId).toBeNull()
    expect(fake.loaded.has(lateThread)).toBe(false)
    expect(fake.threads.get(sibling)?.runningTurnId).toBe('sibling-turn')
    expect(fake.requests.filter(({ method }) => method === 'turn/interrupt')).toEqual([
      { method: 'turn/interrupt', params: { threadId: lateThread, turnId: `${depth}-turn` } }
    ])
  })

  it('interrupts root, nested native subagents, and post-interrupt mailbox turns without archiving', async () => {
    const fake = scriptedCodexServer({
      'sub-1': {
        parentThreadId: 'thread-1',
        runningTurnId: 'turn-sub-1',
        mailboxFollowUpTurnId: 'turn-sub-1-mailbox'
      },
      'sub-2': {
        parentThreadId: 'sub-1',
        runningTurnId: 'turn-sub-2'
      }
    })
    const pool = new CodexSharedServerPool(
      fake.connect,
      async () => true,
      () => undefined
    )
    const connA = await pool.open(launch(), chat().handlers, {
      sessionId: 'chat-a',
      skillRoots: [],
      codexVersion: 'codex-cli 0.167.0'
    })
    const connB = await pool.open(launch(), chat().handlers, {
      sessionId: 'chat-b',
      skillRoots: [],
      codexVersion: 'codex-cli 0.167.0'
    })
    const threadA = await startThread(connA)
    const threadB = await startThread(connB)
    fake.threads.get(threadA)!.runningTurnId = 'turn-a-1'
    fake.threads.get(threadB)!.runningTurnId = 'turn-b-1'

    expect(await connA.close()).toBe(true)

    // No turn remains running anywhere in chat A's subtree; chat B keeps running undisturbed.
    expect(fake.threads.get(threadA)!.runningTurnId).toBeNull()
    expect(fake.threads.get('sub-1')!.runningTurnId).toBeNull()
    expect(fake.threads.get('sub-2')!.runningTurnId).toBeNull()
    expect(fake.threads.get(threadB)!.runningTurnId).toBe('turn-b-1')

    // Every turn in the subtree (including the post-interrupt mailbox follow-up) was interrupted.
    const interrupted = fake.requests
      .filter((r) => r.method === 'turn/interrupt')
      .map((r) => ({ threadId: r.params?.threadId, turnId: r.params?.turnId }))
    expect(interrupted).toEqual(
      expect.arrayContaining([
        { threadId: threadA, turnId: 'turn-a-1' },
        { threadId: 'sub-1', turnId: 'turn-sub-1' },
        { threadId: 'sub-2', turnId: 'turn-sub-2' },
        { threadId: 'sub-1', turnId: 'turn-sub-1-mailbox' }
      ])
    )

    // Every loaded thread in chat A's subtree was unsubscribed; chat B stayed loaded.
    const unsubscribed = fake.requests
      .filter((r) => r.method === 'thread/unsubscribe')
      .map((r) => r.params?.threadId)
    expect(new Set(unsubscribed)).toEqual(new Set([threadA, 'sub-1', 'sub-2']))
    expect(fake.loaded.has(threadB)).toBe(true)
    expect(fake.loaded.has(threadA)).toBe(false)
    expect(fake.loaded.has('sub-1')).toBe(false)
    expect(fake.loaded.has('sub-2')).toBe(false)

    // Codex's thread list stays untouched: never archive or delete.
    const methods = fake.requests.map((r) => r.method)
    expect(methods).not.toContain('thread/archive')
    expect(methods).not.toContain('thread/delete')
  })

  it('stops an unopened kept chat on a shared server and refuses delete if a subagent refuses to stop', async () => {
    const fake = scriptedCodexServer({
      'kept-root': { parentThreadId: null, runningTurnId: 'turn-kept-root' },
      'kept-sub': {
        parentThreadId: 'kept-root',
        runningTurnId: 'turn-kept-sub',
        mailboxFollowUpTurnId: 'turn-kept-sub-followup'
      },
      'other-chat': { parentThreadId: null, runningTurnId: 'turn-other' }
    })
    const server = new CodexSharedServer(
      { key: 'k', launch: launch(), chatEnv: {} },
      () => {},
      fake.connect,
      async () => true
    )
    await server.ready
    // Mark as reattached so stopIfAlone keeps the shared server alive for other kept chats.
    Object.assign(server.physicalConnection!, { relay: { reattached: true } })

    // First attempt fails subtree discovery: delete stays retryable with no leaked lease.
    fake.setFailLoadedList(true)
    expect(
      await stopUnopenedKeptCodexChat(server, {
        sessionId: 'kept-session',
        workload: 'workload-kept',
        rootThreadIds: ['kept-root']
      })
    ).toBe(false)
    expect(server.leases.size).toBe(0)
    expect(server.keep.endedChats.has('kept-session')).toBe(false)

    // Retry succeeds once discovery answers: interrupts subtree + mailbox follow-up & unsubscribes.
    fake.setFailLoadedList(false)
    const stopped = await stopUnopenedKeptCodexChat(server, {
      sessionId: 'kept-session',
      workload: 'workload-kept',
      rootThreadIds: ['kept-root']
    })

    expect(stopped).toBe(true)
    expect(server.keep.endedChats.has('kept-session')).toBe(true)
    expect(fake.threads.get('kept-root')!.runningTurnId).toBeNull()
    expect(fake.threads.get('kept-sub')!.runningTurnId).toBeNull()
    expect(fake.threads.get('other-chat')!.runningTurnId).toBe('turn-other')
    expect(fake.loaded.has('kept-root')).toBe(false)
    expect(fake.loaded.has('kept-sub')).toBe(false)
    expect(fake.loaded.has('other-chat')).toBe(true)
    expect(fake.requests.map((r) => r.method)).not.toContain('thread/archive')
    expect(fake.requests.map((r) => r.method)).not.toContain('thread/delete')
  })

  it('interrupts and unsubscribes a dedicated server subtree without archiving', async () => {
    const fake = scriptedCodexServer({
      'ded-root': { parentThreadId: null, runningTurnId: 'turn-ded-root' },
      'ded-sub': {
        parentThreadId: 'ded-root',
        runningTurnId: 'turn-ded-sub',
        mailboxFollowUpTurnId: 'turn-ded-sub-followup'
      },
      'ded-grandchild': {
        parentThreadId: 'ded-sub',
        runningTurnId: 'turn-ded-grandchild'
      }
    })

    await stopCodexDedicatedSubtree({
      connection: fake.connection,
      rootThreadIds: ['ded-root'],
      timeoutMs: 2_000
    })

    expect(fake.threads.get('ded-root')!.runningTurnId).toBeNull()
    expect(fake.threads.get('ded-sub')!.runningTurnId).toBeNull()
    expect(fake.threads.get('ded-grandchild')!.runningTurnId).toBeNull()
    expect(fake.loaded.size).toBe(0)
    const methods = fake.requests.map((r) => r.method)
    expect(methods).not.toContain('thread/archive')
    expect(methods).not.toContain('thread/delete')
  })

  it('walks unloaded intermediate ancestors, preserves spawn labels, and refuses late-spawned work or overlapping deletes', async () => {
    const fake = scriptedCodexServer({
      'kept-root': { parentThreadId: null, runningTurnId: 'turn-root' },
      'kept-middle': { parentThreadId: 'kept-root', runningTurnId: null, loaded: false },
      'kept-leaf': {
        parentThreadId: 'kept-middle',
        runningTurnId: 'turn-leaf',
        agentPath: '/root/worker_a',
        mailboxFollowUpTurnId: 'turn-leaf-2',
        spawnOnInterrupt: { turnId: 'turn-leaf-2', childId: 'late-child', childTurnId: 'turn-late' }
      }
    })
    const server = new CodexSharedServer(
      { key: 'k2', launch: launch(), chatEnv: {} },
      () => {},
      fake.connect,
      async () => true
    )
    await server.ready
    Object.assign(server.physicalConnection!, { relay: { reattached: true } })

    // Overlapping unopened deletes coalesce onto one proof; late-spawned child after pass 2 fails proof.
    const [first, second] = await Promise.all([
      stopUnopenedKeptCodexChat(server, {
        sessionId: 'kept-deep',
        workload: 'w-deep',
        rootThreadIds: ['kept-root']
      }),
      stopUnopenedKeptCodexChat(server, {
        sessionId: 'kept-deep',
        workload: 'w-deep',
        rootThreadIds: ['kept-root']
      })
    ])
    expect(first).toBe(false)
    expect(second).toBe(false)
    expect(server.leases.size).toBe(0)
    expect(server.keep.spawnSources.get('kept-leaf')).toEqual({
      parentThreadId: 'kept-middle',
      label: 'worker_a'
    })

    // Retry finishes stopping the late-spawned child and unsubscribes every loaded thread.
    expect(
      await stopUnopenedKeptCodexChat(server, {
        sessionId: 'kept-deep',
        workload: 'w-deep',
        rootThreadIds: ['kept-root']
      })
    ).toBe(true)
    expect(fake.threads.get('kept-leaf')!.runningTurnId).toBeNull()
    expect(fake.threads.get('late-child')!.runningTurnId).toBeNull()
    expect(fake.loaded.size).toBe(0)
  })

  it('enforces overall phase deadline during dedicated subtree discovery', async () => {
    vi.useFakeTimers()
    try {
      let readCalls = 0
      const reads: Pick<CodexAppServerConnection, 'request'> = {
        request: async (method) => {
          if (method === 'thread/loaded/list') {
            return {
              data: ['root', ...Array.from({ length: 12 }, (_, i) => `t-${i}`)],
              nextCursor: null
            }
          }
          readCalls += 1
          // ast-grep-ignore: test-no-real-time-wait -- driven by vi.useFakeTimers() to test deadline cutoff
          await new Promise((resolve) => setTimeout(resolve, 600))
          throw new Error('timeout')
        }
      }
      const pending = discoverCodexLoadedSubtree({ reads, roots: ['root'], timeoutMs: 500 })
      await vi.advanceTimersByTimeAsync(2_000)
      const result = await pending
      expect(result.ok).toBe(false)
      // At 500ms timeout (1000ms total deadline) and 600ms per read, only the first 2 waves of 4 start.
      expect(readCalls).toBeLessThanOrEqual(8)
    } finally {
      vi.useRealTimers()
    }
  })

  it('fails closed when ancestor traversal exhausts its hop cap before resolving a running leaf', async () => {
    const chain: Record<string, FakeThread> = {
      root: { parentThreadId: null, runningTurnId: null, loaded: true }
    }
    let parent = 'root'
    for (let i = 1; i <= 20; i += 1) {
      const id = `ancestor-${i}`
      chain[id] = { parentThreadId: parent, runningTurnId: null, loaded: false }
      parent = id
    }
    chain.leaf = { parentThreadId: parent, runningTurnId: 'turn-leaf', loaded: true }

    const fake = scriptedCodexServer(chain)
    const server = new CodexSharedServer(
      { key: 'k-depth', launch: launch(), chatEnv: {} },
      () => {},
      fake.connect,
      async () => true
    )
    await server.ready
    const lease = new CodexSharedServerLease(server, {}, 'chat-depth', {}, 'w-depth', true)
    lease.threads.add('root')
    const turns = new CodexSharedServerTurns()

    const stopped = await stopCodexLeaseWriter(fake.connection, lease, turns, 2_000)

    expect(stopped).toBe(false)
    expect(fake.requests.filter((r) => r.method === 'turn/interrupt')).toHaveLength(0)
    expect(fake.threads.get('leaf')!.runningTurnId).toBe('turn-leaf')
  })

  it('bounds concurrent turn/interrupt RPC dispatch separately from turn completion waits', async () => {
    vi.useFakeTimers()
    try {
      const threadCount = 12
      const threads = Array.from({ length: threadCount }, (_, i) => `t-${i}`)
      const turns = new CodexSharedServerTurns()
      const lease = new CodexSharedServerLease(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stopCodexLeaseWriter only reads lease sets on this test lease.
        {} as unknown as CodexSharedServer,
        {},
        'chat-conc',
        {},
        'w-conc',
        true
      )
      for (const threadId of threads) {
        lease.threads.add(threadId)
        turns.noteStarted(threadId, `turn-${threadId}`)
      }

      let inFlightInterrupts = 0
      let maxInFlightInterrupts = 0
      const dispatchedInterrupts: string[] = []
      const physical: Pick<CodexAppServerConnection, 'request'> = {
        request: async (method, params) => {
          if (method === 'thread/loaded/list') {
            return { data: threads, nextCursor: null }
          }
          if (method === 'thread/read') {
            return { thread: { id: params?.threadId, source: null } }
          }
          if (method === 'turn/interrupt') {
            inFlightInterrupts += 1
            maxInFlightInterrupts = Math.max(maxInFlightInterrupts, inFlightInterrupts)
            dispatchedInterrupts.push(String(params?.threadId))
            // Yield once so concurrency cap is exercised without blocking on turn/completed.
            await Promise.resolve()
            inFlightInterrupts -= 1
            return {}
          }
          return { data: [], nextCursor: null }
        }
      }

      let settled = false
      const pending = stopCodexLeaseWriter(physical, lease, turns, 5_000).then((result) => {
        settled = true
        return result
      })

      // All 12 RPCs dispatch immediately in bounded waves of 4 without waiting for any 15s completion.
      await vi.advanceTimersByTimeAsync(0)
      expect(dispatchedInterrupts).toHaveLength(threadCount)
      expect(maxInFlightInterrupts).toBeLessThanOrEqual(4)
      expect(settled).toBe(false)

      // One completion-proof timeout window (5s + 10s) settles all 12 waits concurrently as unproven.
      await vi.advanceTimersByTimeAsync(15_000)
      expect(await pending).toBe(false)
    } finally {
      vi.useRealTimers()
    }
  })

  it('refuses unopened kept shared deletion when turns stop but workload cleanup fails', async () => {
    const fake = scriptedCodexServer({
      'kept-root': { parentThreadId: null, runningTurnId: 'turn-kept-root' }
    })
    const server = new CodexSharedServer(
      { key: 'k-workload', launch: launch(), chatEnv: {} },
      () => {},
      fake.connect,
      async () => true
    )
    await server.ready
    Object.assign(server.physicalConnection!, { relay: { reattached: true } })

    fake.setFailUnsubscribe(true)
    const first = await stopUnopenedKeptCodexChat(server, {
      sessionId: 'kept-workload-fail',
      workload: 'w-fail',
      rootThreadIds: ['kept-root']
    })

    // Turns stopped, but thread/unsubscribe failed (workloadGone: false): must not mark run ended.
    expect(first).toBe(false)
    expect(fake.threads.get('kept-root')!.runningTurnId).toBeNull()
    expect(fake.loaded.has('kept-root')).toBe(true)
    expect(server.keep.endedChats.has('kept-workload-fail')).toBe(false)
    expect(server.leases.size).toBe(0)

    // Retry succeeds once unsubscribe works.
    fake.setFailUnsubscribe(false)
    const second = await stopUnopenedKeptCodexChat(server, {
      sessionId: 'kept-workload-fail',
      workload: 'w-fail',
      rootThreadIds: ['kept-root']
    })
    expect(second).toBe(true)
    expect(fake.loaded.has('kept-root')).toBe(false)
    expect(server.keep.endedChats.has('kept-workload-fail')).toBe(true)
  })

  it.each(EXITS)(
    'an opened chat on a server whose exit was %s proves its workload gone: %s',
    async (exit, stopped) => {
      const fake = scriptedCodexServer({})
      const server = new CodexSharedServer(
        { key: 'k-opened', launch: launch(), chatEnv: {} },
        () => {},
        fake.connect,
        async () => true
      )
      await server.ready
      const lease = new CodexSharedServerLease(server, {}, 'opened', {}, 'w-opened', true)
      server.leases.add(lease)
      exitServer(server, fake.connection, exit)

      expect(lease.closeResult?.tree).toBe(stopped ? 'exited' : 'unverifiable')
      expect(lease.processTreeUnproven).toBe(!stopped)
    }
  )

  it.each(EXITS)(
    'a server exit %s before an unopened kept delete proves the stop: %s',
    async (exit, stopped) => {
      const fake = scriptedCodexServer({
        'kept-root': { parentThreadId: null, runningTurnId: 'turn-kept-root' }
      })
      const server = new CodexSharedServer(
        { key: 'k-exited', launch: launch(), chatEnv: {} },
        () => {},
        fake.connect,
        async () => true
      )
      await server.ready
      exitServer(server, fake.connection, exit)

      expect(
        await stopUnopenedKeptCodexChat(server, {
          sessionId: 'kept-exited',
          workload: 'w-exited',
          rootThreadIds: ['kept-root']
        })
      ).toBe(stopped)
      expect(server.keep.endedChats.has('kept-exited')).toBe(stopped)
    }
  )

  it.each(EXITS.filter(([exit]) => exit !== 'observed'))(
    'refuses an unopened kept delete whose server exit is %s during the stop',
    async (exit) => {
      const fake = scriptedCodexServer({
        'kept-root': { parentThreadId: null, runningTurnId: 'turn-kept-root' }
      })
      const server = new CodexSharedServer(
        { key: 'k-lost', launch: launch(), chatEnv: {} },
        () => {},
        fake.connect,
        async () => true
      )
      await server.ready
      const request = fake.connection.request.bind(fake.connection)
      fake.connection.request = (method, params, options) => {
        if (method === 'thread/loaded/list') {
          exitServer(server, fake.connection, exit)
        }
        return request(method, params, options)
      }

      expect(
        await stopUnopenedKeptCodexChat(server, {
          sessionId: 'kept-lost',
          workload: 'w-lost',
          rootThreadIds: ['kept-root']
        })
      ).toBe(false)
      expect(server.keep.endedChats.has('kept-lost')).toBe(false)
      expect(server.leases.size).toBe(0)
    }
  )

  it('closes a never-prompted shared Codex chat cleanly when thread/turns/list rejects with -32600 not materialized yet', async () => {
    const { fakeCodex, chat, startThread } = await import('./codex-shared-server-pool-fixture')
    const codex = fakeCodex()
    const firstChat = chat()
    const secondChat = chat()
    const first = await codex.pool.open(launch(), firstChat.handlers, {
      sessionId: 'chat-unmaterialized-1',
      skillRoots: []
    })
    const second = await codex.pool.open(launch(), secondChat.handlers, {
      sessionId: 'chat-unmaterialized-2',
      skillRoots: []
    })

    // Both chats share one server; chat 1 opens a thread without sending any user message.
    expect(codex.servers).toHaveLength(1)
    const threadId = await startThread(first)

    // Closing chat 1 queries thread/turns/list (which rejects -32600 not materialized yet)
    // and still proves stop cleanly without killing the shared server or disturbing chat 2.
    await expect(first.close()).resolves.toBe(true)
    expect(
      codex.servers[0].requests.some(
        (request) => request.method === 'thread/turns/list' && request.params?.threadId === threadId
      )
    ).toBe(true)
    expect(second.closed).toBe(false)
    expect(secondChat.exits).toHaveLength(0)

    await expect(second.close()).resolves.toBe(true)
  })

  it('closes concurrent ephemeral shared Codex leases cleanly when idle and refuses stop proof when active', async () => {
    const { fakeCodex, chat } = await import('./codex-shared-server-pool-fixture')
    const codex = fakeCodex()
    const firstChat = chat()
    const secondChat = chat()
    const first = await codex.pool.open(launch(), firstChat.handlers, {
      sessionId: 'tidy-ephemeral-1',
      skillRoots: [],
      keepable: false
    })
    const second = await codex.pool.open(launch(), secondChat.handlers, {
      sessionId: 'tidy-ephemeral-2',
      skillRoots: [],
      keepable: false
    })

    expect(codex.servers).toHaveLength(1)
    await first.request('thread/start', { cwd: '/work', ephemeral: true })
    await second.request('thread/start', { cwd: '/work', ephemeral: true })

    await expect(first.close()).resolves.toBe(true)
    expect(second.closed).toBe(false)
    expect(secondChat.exits).toHaveLength(0)
    await expect(second.close()).resolves.toBe(true)

    const activeReads: Pick<CodexAppServerConnection, 'request'> = {
      request: async (method) => {
        if (method === 'thread/turns/list') {
          throw toCodexAppServerResponseError('thread/turns/list', {
            code: -32600,
            message: 'ephemeral threads do not support thread/turns/list'
          })
        }
        return { thread: { id: 'ephemeral-active', ephemeral: true, status: { type: 'active' } } }
      }
    }
    await expect(
      seedRunningCodexTurns(activeReads, ['ephemeral-active'], new CodexSharedServerTurns(), 2_000)
    ).resolves.toBe(false)
  })

  it('fails closed when thread/loaded/list is unsupported so unclaimed subagents cannot keep running', async () => {
    const reads: Pick<CodexAppServerConnection, 'request'> = {
      request: async (method) => {
        if (method === 'thread/loaded/list') {
          throw new CodexAppServerUnsupportedError('thread/loaded/list unsupported')
        }
        return { data: [], nextCursor: null }
      }
    }
    const discovered = await discoverCodexLoadedSubtree({
      reads,
      roots: ['root'],
      timeoutMs: 2_000
    })
    expect(discovered.ok).toBe(false)
    expect(discovered.loadedSubtree).toEqual(['root'])

    const turns = new CodexSharedServerTurns()
    const lease = new CodexSharedServerLease(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: stopCodexLeaseWriter only reads lease sets on this test lease.
      {} as unknown as CodexSharedServer,
      {},
      'chat-unsupported-list',
      {},
      'w-unsupported-list',
      true
    )
    lease.threads.add('root')
    const stopped = await stopCodexLeaseWriter(reads, lease, turns, 2_000)
    expect(stopped).toBe(false)
  })

  it('forwards serverPid, leaseId, and watcherPid into the server-release process sweep', async () => {
    const sweepCalls: [number, string, number | undefined][] = []
    const sweep = async (serverPid: number, leaseId: string, watcherPid?: number) => {
      sweepCalls.push([serverPid, leaseId, watcherPid])
      return true
    }

    const withWatcher = scriptedCodexServer({
      'kept-root': { parentThreadId: null, runningTurnId: null }
    })
    Object.assign(withWatcher.connection, { pid: 6100, watcherPid: 6101 })
    const server = new CodexSharedServer(
      { key: 'k-sweep-watcher', launch: launch(), chatEnv: {} },
      () => {},
      withWatcher.connect,
      sweep
    )
    await server.ready
    Object.assign(server.physicalConnection!, { relay: { reattached: true } })

    expect(
      await stopUnopenedKeptCodexChat(server, {
        sessionId: 'kept-sweep',
        workload: 'w-sweep-args',
        rootThreadIds: ['kept-root']
      })
    ).toBe(true)

    const opened = new CodexSharedServerLease(server, {}, 'open-sweep', {}, 'w-open-args', true)
    server.leases.add(opened)
    expect(await opened.close()).toBe(true)

    const withoutWatcher = scriptedCodexServer({})
    Object.assign(withoutWatcher.connection, { pid: 6200 })
    const plainServer = new CodexSharedServer(
      { key: 'k-sweep-plain', launch: launch(), chatEnv: {} },
      () => {},
      withoutWatcher.connect,
      sweep
    )
    await plainServer.ready
    const plainLease = new CodexSharedServerLease(
      plainServer,
      {},
      'plain-sweep',
      {},
      'w-plain-args',
      true
    )
    plainServer.leases.add(plainLease)
    expect(await plainLease.close()).toBe(true)

    expect(sweepCalls).toEqual([
      [6100, 'w-sweep-args', 6101],
      [6100, 'w-open-args', 6101],
      [6200, 'w-plain-args', undefined]
    ])
  })
})
