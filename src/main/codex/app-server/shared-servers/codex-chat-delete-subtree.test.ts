import { describe, expect, it } from 'vitest'
import type {
  CodexAppServerConnection,
  CodexAppServerConnectionHandlers
} from '../codex-app-server-connection-types'
import { withLostProviderOutcome } from '../../../provider-process/provider-process-exit-status'
import { CodexSharedServer } from './codex-shared-server'
import { CodexSharedServerLease } from './codex-shared-server-lease'
import { CodexSharedServerPool } from './codex-shared-server-pool'
import { CodexSharedServerTurns } from './codex-shared-server-turns'
import { stopCodexLeaseWriter, stopUnopenedKeptCodexChat } from './codex-shared-server-writer-stop'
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
  backgroundTerminals?: { processId: string }[]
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
        result = { data: threads.get(threadId)?.backgroundTerminals ?? [], nextCursor: null }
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

  it('leaves the turn running when the chat reopens while its threads are read', async () => {
    const fake = scriptedCodexServer({
      'kept-root': { parentThreadId: null, runningTurnId: 'turn-root' }
    })
    const server = new CodexSharedServer(
      { key: 'k-reopened', launch: launch(), chatEnv: {} },
      () => {},
      fake.connect,
      async () => true
    )
    await server.ready

    const stopped = await stopUnopenedKeptCodexChat(server, {
      sessionId: 'reopened',
      workload: 'w-reopened',
      rootThreadIds: ['kept-root'],
      current: () => !fake.requests.some((r) => r.method === 'thread/turns/list')
    })

    expect(stopped).toBe(false)
    expect(fake.requests.filter((r) => r.method === 'turn/interrupt')).toEqual([])
    expect(server.draining).toBe(false)
  })

  it('leaves background commands running when the chat reopens while they are listed', async () => {
    const fake = scriptedCodexServer({
      'kept-root': {
        parentThreadId: null,
        runningTurnId: null,
        backgroundTerminals: [{ processId: 'dev-server' }]
      }
    })
    const server = new CodexSharedServer(
      { key: 'k-listing', launch: launch(), chatEnv: {} },
      () => {},
      fake.connect,
      async () => true
    )
    await server.ready
    const partials: string[] = []
    server.keep.recordPartial = (sessionId) => void partials.push(sessionId)

    const stopped = await stopUnopenedKeptCodexChat(server, {
      sessionId: 'reopened',
      workload: 'w-listing',
      rootThreadIds: ['kept-root'],
      current: () => !fake.requests.some((r) => r.method === 'thread/backgroundTerminals/list')
    })

    expect(stopped).toBe(false)
    const methods = fake.requests.map((r) => r.method)
    expect(methods).toContain('thread/backgroundTerminals/list')
    expect(methods).not.toContain('thread/backgroundTerminals/terminate')
    expect(methods).not.toContain('thread/unsubscribe')
    // A partial cleanup on record would refuse the reopened chat's reattach.
    expect(partials).toEqual([])
    expect(server.draining).toBe(false)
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
})
