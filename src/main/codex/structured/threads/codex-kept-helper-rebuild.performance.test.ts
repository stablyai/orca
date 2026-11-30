import { expect, it } from 'vitest'
import { setImmediate } from 'node:timers/promises'
import { CodexThreadSpawnSourceCache } from '../../app-server/shared-servers/codex-thread-spawn-source-cache'
import { rebuildKeptCodexHelpers } from './codex-kept-helper-rebuild'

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
