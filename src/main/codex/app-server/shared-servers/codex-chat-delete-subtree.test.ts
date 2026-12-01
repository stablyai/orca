import { describe, expect, it } from 'vitest'
import type {
  CodexAppServerConnection,
  CodexAppServerConnectionHandlers
} from '../codex-app-server-connection-types'
import { CodexSharedServer } from './codex-shared-server'
import { CodexSharedServerPool } from './codex-shared-server-pool'
import { stopUnopenedKeptCodexChat } from './codex-shared-server-writer-stop'
import { stopCodexDedicatedSubtree } from './codex-thread-subtree-stop'
import { chat, launch, startThread } from './codex-shared-server-pool-fixture'

type FakeThread = {
  parentThreadId: string | null
  runningTurnId: string | null
  /** Next turn started by Codex's subagent mailbox immediately after the first interrupt settles. */
  mailboxFollowUpTurnId?: string | null
  /** True simulates a turn that ignores turn/interrupt (never emits turn/completed). */
  ignoreInterrupt?: boolean
}

function scriptedCodexServer(initialThreads: Record<string, FakeThread>) {
  const threads = new Map<string, FakeThread>(
    Object.entries(initialThreads).map(([id, state]) => [id, { ...state }])
  )
  const loaded = new Set<string>(threads.keys())
  const requests: { method: string; params?: Record<string, unknown> }[] = []
  let handlers: CodexAppServerConnectionHandlers = {}
  let nextThread = 1
  let failLoadedList = false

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
              ? { subAgent: { thread_spawn: { parent_thread_id: entry.parentThreadId } } }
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
        }
      } else if (method === 'thread/backgroundTerminals/list') {
        result = { data: [], nextCursor: null }
      } else if (method === 'thread/unsubscribe') {
        loaded.delete(threadId)
        result = { status: 'unsubscribed' }
      }
      options?.onReply?.(result)
      return result
    },
    notify: () => {},
    respond: () => {},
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
    connect: async (_launch: unknown, h: CodexAppServerConnectionHandlers = {}) => {
      handlers = h
      return connection
    }
  }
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
})
