// Perf contract for PR #53559: descendant discovery builds a child adjacency map once and
// runs visited-set BFS from roots, keeping reverse-ordered chain traversal O(N) at N and 10N.
import { describe, expect, it, vi } from 'vitest'
import type {
  CodexAppServerConnection,
  CodexThreadSpawnSource,
  CodexThreadSpawnSources
} from '../codex-app-server-connection-types'
import { discoverCodexLoadedSubtree } from './codex-thread-subtree-stop'

async function measureReverseChain(links: number): Promise<{
  ok: boolean
  loadedCount: number
  hasUnrelated: boolean
  hasCycleNode: boolean
  setHasCalls: number
  readCalls: number
}> {
  const cache = new Map<string, CodexThreadSpawnSource>()
  cache.set('root', null)
  cache.set('unrelated', null)
  cache.set('cycle-a', { parentThreadId: 'cycle-b', label: null })
  cache.set('cycle-b', { parentThreadId: 'cycle-a', label: null })

  // Reverse order: descendants appear before their ancestors in loaded list.
  const loaded: string[] = []
  for (let i = links; i >= 1; i -= 1) {
    const id = `node-${i}`
    const parentId = i === 1 ? 'root' : `node-${i - 1}`
    cache.set(id, { parentThreadId: parentId, label: null })
    loaded.push(id)
  }
  loaded.push('unrelated', 'cycle-a', 'cycle-b', 'root')

  let readCalls = 0
  const reads: Pick<CodexAppServerConnection, 'request'> = {
    request: async (method) => {
      if (method === 'thread/loaded/list') {
        return { data: loaded, nextCursor: null }
      }
      readCalls += 1
      return { thread: { id: 'unexpected', source: null } }
    }
  }
  const spawnSources: CodexThreadSpawnSources = {
    get: (threadId) => cache.get(threadId),
    read: async (threadId) => cache.get(threadId)
  }

  const spy = vi.spyOn(Set.prototype, 'has')
  try {
    const result = await discoverCodexLoadedSubtree({
      reads,
      roots: ['root'],
      timeoutMs: 2_000,
      spawnSources
    })
    return {
      ok: result.ok,
      loadedCount: result.loadedSubtree.length,
      hasUnrelated: result.subtree.has('unrelated'),
      hasCycleNode: result.subtree.has('cycle-a') || result.subtree.has('cycle-b'),
      setHasCalls: spy.mock.calls.length,
      readCalls
    }
  } finally {
    spy.mockRestore()
  }
}

describe('discoverCodexLoadedSubtree O(N) descendant discovery contract', () => {
  it('scales linearly from N=100 to 10N=1000 on reverse-ordered chains with cycles', async () => {
    const small = await measureReverseChain(100)
    const large = await measureReverseChain(1_000)

    expect(small.ok).toBe(true)
    expect(small.loadedCount).toBe(101)
    expect(small.hasUnrelated).toBe(false)
    expect(small.hasCycleNode).toBe(false)
    expect(small.readCalls).toBe(0)

    expect(large.ok).toBe(true)
    expect(large.loadedCount).toBe(1_001)
    expect(large.hasUnrelated).toBe(false)
    expect(large.hasCycleNode).toBe(false)
    expect(large.readCalls).toBe(0)

    // Quadratic fixed-point scanning produces ~100x growth (10k -> 1M) for 10x input;
    // O(N) adjacency-map BFS stays linear (~10x growth, well under 15x).
    const ratio = large.setHasCalls / small.setHasCalls
    expect(ratio).toBeLessThan(15)
    expect(large.setHasCalls).toBeLessThan(10_000)
  })
})
