import { expect, it } from 'vitest'
import { setImmediate } from 'node:timers/promises'
import { CodexThreadSpawnSourceCache } from '../../app-server/shared-servers/codex-thread-spawn-source-cache'
import { rebuildKeptCodexHelpers } from './codex-kept-helper-rebuild'
import { catchUpCodexThread } from './codex-structured-thread-catch-up'
import { chat, codexWith, SESSION } from './codex-thread-catch-up-contract-test-fixture'
import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { StructuredAgentSessionEventSink } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'

// PR #52900: chats reopening at once on one shared server look for loaded helpers only metadata
// names. Each loaded thread's source is read once for all of them, not once per chat (C×U reads
// against the server's four read permits).

async function reopenAtOnce(chats: number, loaded: number): Promise<number> {
  const ids = Array.from({ length: loaded }, (_, at) => `loaded-${String(at).padStart(3, '0')}`)
  const sources = new CodexThreadSpawnSourceCache()
  let lists = 0
  let reads = 0
  // Every chat has listed the loaded threads before any read answers.
  let opened!: () => void
  const barrier = new Promise<void>((resolve) => (opened = resolve))
  const connection = {
    request: async (method: string) => {
      if (method === 'thread/loaded/list') {
        if (++lists === chats) {
          void setImmediate().then(opened)
        }
        return { data: ids, nextCursor: null }
      }
      reads += 1
      await barrier
      return { thread: { source: { subAgent: { thread_spawn: { parent_thread_id: 'other' } } } } }
    },
    relay: {
      reattached: false,
      ownServer: false,
      releaseOutput: () => {},
      endedWork: () => undefined,
      openWork: () => undefined,
      claimHelper: () => true,
      heldByOther: () => false,
      spawnSources: sources
    }
  }
  await Promise.all(
    Array.from({ length: chats }, (_, at) =>
      rebuildKeptCodexHelpers({
        connection,
        sessionId: `chat-${at}`,
        primaryThreadId: `root-${at}`,
        spawned: new Map(),
        followed: [],
        working: new Map(),
        hadHelpers: true,
        catchUp: async () => true,
        onError: () => {}
      })
    )
  )
  return reads
}

it('reads each loaded thread once however many chats reopen at once', async () => {
  for (const loaded of [8, 80]) {
    expect(await reopenAtOnce(1, loaded)).toBe(loaded)
    expect(await reopenAtOnce(4, loaded)).toBe(loaded)
  }
})

// PR #52900: a helper's reopen restores only the turns its history discovery picked, not every
// settled turn on the same page (each restore reads and re-projects its saved rows).
it("restores only a helper's changed turn, however long its history", async () => {
  for (const turns of [10, 100]) {
    const c = await chat({ now: 1_700_000_000_000 })
    let restores = 0
    const wrapped = new WeakMap<object, unknown>()
    const sink = new Proxy(c.deferred.sink, {
      get(target, key) {
        const value = Reflect.get(target, key, target)
        if (key !== 'journalHistory' || typeof value !== 'function') {
          return typeof value === 'function' ? value.bind(target) : value
        }
        return () => {
          const history = value.call(target)
          if (!history) {
            return history
          }
          if (!wrapped.has(history)) {
            const reads = new Proxy(history.reads, {
              get(readsTarget, name) {
                const read = Reflect.get(readsTarget, name, readsTarget)
                if (name === 'historyItems') {
                  return (...args: unknown[]) => {
                    restores += 1
                    return read.apply(readsTarget, args)
                  }
                }
                return typeof read === 'function' ? read.bind(readsTarget) : read
              }
            })
            wrapped.set(
              history,
              new Proxy(history, {
                get: (h, name) => {
                  const field = Reflect.get(h, name, h)
                  return name === 'reads'
                    ? reads
                    : typeof field === 'function'
                      ? field.bind(h)
                      : field
                }
              })
            )
          }
          return wrapped.get(history)
        }
      }
    }) as StructuredAgentSessionEventSink
    const history = (last: string) =>
      Array.from({ length: turns }, (_, at) => ({
        id: `h-${at}`,
        status: 'completed',
        itemsView: 'full',
        startedAt: 1_700_000_000 + at,
        completedAt: 1_700_000_000 + at,
        items: [
          { type: 'agentMessage', id: `m-${at}`, text: at === turns - 1 ? last : `answer ${at}` }
        ]
      }))
    const rebuild = async (last: string) => {
      await catchUpCodexThread({
        connection: codexWith(history(last)),
        threadId: 'helper',
        sessionId: SESSION,
        sink,
        liveTurns: true,
        helper: {
          turnScope: AGENT_JOURNAL_THREAD_SCOPE,
          linkage: () => ({ agentId: 'helper', producerKind: 'agent' })
        }
      })
      await c.deferred.drained()
    }
    await rebuild('first')
    restores = 0
    // Its latest turn changed while no app was attached; every earlier one is saved and settled.
    await rebuild('first, then more')
    expect(restores).toBe(1)
  }
})
