import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CodexSharedServerGenerationsByKey,
  countCodexSharedServerGenerations
} from './codex-shared-server-generation-cap'
import { CODEX_SHARED_SERVER_HUNG_MS } from './codex-shared-server-hang-watch'
import { CodexSharedServerMemoryCeiling } from './codex-shared-server-memory-ceiling'
import { chat, fakeCodex, launch } from './codex-shared-server-pool-fixture'

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

describe('shared Codex server retirement', () => {
  // PR #53916: staggered deadlines repeatedly scanned the watchdog and retirement registries.
  it.each([100, 1_000])('batches %i staggered requests into one retirement pass', async (count) => {
    vi.spyOn(CodexSharedServerMemoryCeiling.prototype, 'sampleIfStale').mockImplementation(() => {})
    const { pool } = fakeCodex()
    let retirementVisits = 0
    const chats = await Promise.all(
      Array.from({ length: count }, async (_, i) => {
        const handlers = chat()
        const lease = await pool.open(launch(), handlers.handlers, {
          sessionId: `staggered-${i}`,
          skillRoots: []
        })
        lease.sharedRecovery?.setProtectedWorkload(() => {
          retirementVisits += 1
          return false
        })
        return { lease, exits: handlers.exits }
      })
    )

    vi.useFakeTimers()
    const pending = chats.map(({ lease }) => {
      const open = lease.request('thread/start', { holdOpen: true }, { timeoutMs: null })
      vi.advanceTimersByTime(1)
      return open.catch(() => {})
    })

    expect(vi.getTimerCount()).toBe(1)
    const started = Date.now() - count
    await vi.advanceTimersToNextTimerAsync()
    expect(Date.now() - started).toBe(CODEX_SHARED_SERVER_HUNG_MS)
    expect(retirementVisits).toBe(0)
    expect(vi.getTimerCount()).toBe(1)

    await vi.advanceTimersToNextTimerAsync()
    expect(Date.now() - started).toBe(CODEX_SHARED_SERVER_HUNG_MS + count - 1)
    expect(vi.getTimerCount()).toBe(0)
    expect(retirementVisits).toBe(count)
    await Promise.all(pending)
    expect(chats.every(({ exits }) => exits.length === 1 && exits[0]?.expected === false)).toBe(
      true
    )
  })

  // PR #53916: a generation admission inspected every unrelated stopping and unproven key.
  it.each([100, 1_000])('makes no unrelated reads during %i generation counts', (count) => {
    type Generation = { spec: { key: string }; treeSettled: boolean }
    const stopping = new CodexSharedServerGenerationsByKey<Generation>()
    const unproven = new CodexSharedServerGenerationsByKey<Generation>()
    const key = 'requested'
    const requested = { spec: { key }, treeSettled: false }
    stopping.add(requested)
    unproven.add({ spec: { key }, treeSettled: false })

    let unrelatedReads = 0
    for (let i = 0; i < count; i += 1) {
      for (const [prefix, index] of [
        ['stopping', stopping],
        ['unproven', unproven]
      ] as const) {
        index.add({
          get spec() {
            unrelatedReads += 1
            return { key: `${prefix}-${i}` }
          },
          get treeSettled() {
            unrelatedReads += 1
            return false
          }
        })
      }
    }
    unrelatedReads = 0

    const collections = { servers: new Map(), stopping, unproven }
    const counts = Array.from({ length: count }, () =>
      countCodexSharedServerGenerations(collections, key)
    )
    expect(counts.every((generations) => generations === 2)).toBe(true)
    expect(unrelatedReads).toBe(0)
    stopping.delete(requested)
    expect(stopping.get(key)).toBeUndefined()
    expect(countCodexSharedServerGenerations(collections, key)).toBe(1)
  })
})
