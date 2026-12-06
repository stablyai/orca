import { describe, expect, it } from 'vitest'
import { CodexSharedServerTurns } from './codex-shared-server-turns'

describe('shared Codex server turn waits', () => {
  it('keeps nothing from Stop retries that timed out on a turn that never ended', async () => {
    const turns = new CodexSharedServerTurns()
    turns.noteStarted('thread-1', 'turn-1')
    let checks = 0
    const ended = (): boolean => {
      checks += 1
      return turns.runningOn('thread-1') !== 'turn-1'
    }
    // A day of retries at the slowest pace, each giving up at its deadline (1 ms here).
    for (let retry = 0; retry < 288; retry += 1) {
      await expect(turns.waitUntil(ended, 1)).resolves.toBe(false)
    }
    const live = turns.waitUntil(ended, 60_000)
    checks = 0
    turns.observe('turn/completed', { threadId: 'thread-1', turn: { id: 'turn-1' } })
    await expect(live).resolves.toBe(true)
    // Only the one live wait re-checked; the 288 expired ones are gone.
    expect(checks).toBe(1)
  })

  it('wakes per-thread turn completion waiters in O(N) across N and 10N concurrent threads with zero leaked keys', async () => {
    const measure = async (count: number) => {
      const turns = new CodexSharedServerTurns()
      let checks = 0
      const waits: Promise<boolean>[] = []
      for (let i = 0; i < count; i += 1) {
        const threadId = `thread-${i}`
        const turnId = `turn-${i}`
        turns.noteStarted(threadId, turnId)
        waits.push(
          turns.waitUntil(
            () => {
              checks += 1
              return turns.runningOn(threadId) !== turnId
            },
            60_000,
            threadId
          )
        )
      }
      for (let i = 0; i < count; i += 1) {
        turns.observe('turn/completed', { threadId: `thread-${i}`, turn: { id: `turn-${i}` } })
      }
      const results = await Promise.all(waits)
      expect(results.every(Boolean)).toBe(true)
      // A subsequent completion wave must trigger zero extra checks (no leaked waiters).
      const afterSettle = checks
      for (let i = 0; i < count; i += 1) {
        turns.observe('turn/completed', { threadId: `thread-${i}`, turn: { id: `late-${i}` } })
      }
      expect(checks).toBe(afterSettle)
      return checks
    }

    const small = await measure(100)
    const large = await measure(1_000)
    // Each thread checks once on registration and once on its own completion (2N, never N(N+1)/2).
    expect(small).toBe(200)
    expect(large).toBe(2_000)
    expect(large / small).toBe(10)
  })
})
