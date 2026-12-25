import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { HomeRotationReads } from './bot-home-rotation-reads'
import { HOME_ROTATION_OFF } from '../../shared/bots/bot-home-rotation'
import type { AgentSessionJournalReads } from '../native-chat/agent-session-journal/journal-reads'
import type { Bot } from '../../shared/bot-types'

beforeEach(() => vi.useFakeTimers({ now: new Date('2026-12-09T12:00:00') }))
afterEach(() => vi.useRealTimers())

// PR #61479: idle Home ticks must not repeatedly decode unchanged context or unreadable prose.
it('reads unchanged trigger facts once and invalidates on sequence, epoch and session changes', async () => {
  const cached = new HomeRotationReads()
  let cursor = { epoch: 'first', sequence: 1 }
  let turns = 1
  let turnReads = 0
  let contextReads = 0
  const reads = {
    cursor: async () => cursor,
    endedTurnCount: async () => {
      turnReads += 1
      return turns
    },
    contextUsage: async () => {
      contextReads += 1
      return {}
    }
  }
  const policy: NonNullable<Bot['homeRotation']> = {
    since: 0,
    setting: { ...HOME_ROTATION_OFF, on: true, afterTurns: 2, contextTokens: 1024 }
  }
  for (let tick = 0; tick < 60; tick++) {
    expect(await cached.reason('home', policy, 0, reads, Date.now())).toBeNull()
    vi.advanceTimersByTime(60_000)
  }
  expect([turnReads, contextReads]).toEqual([1, 1])
  cursor = { ...cursor, sequence: 2 }
  turns = 2
  expect(await cached.reason('home', policy, 0, reads, Date.now())).toBe('turns')
  expect([turnReads, contextReads]).toEqual([2, 1])
  cursor = { epoch: 'second', sequence: 2 }
  turns = 0
  expect(await cached.reason('home', policy, 0, reads, Date.now())).toBeNull()
  expect(await cached.reason('other-home', policy, 0, reads, Date.now())).toBeNull()
  expect([turnReads, contextReads]).toEqual([4, 3])
  policy.setting.dailyAt = '00:00'
  expect(await cached.reason('other-home', policy, 0, reads, Date.now())).toBe('daily')
  expect([turnReads, contextReads]).toEqual([4, 3])
})

it('backs off a failed source, retries at expiry and immediately admits a changed source', async () => {
  const cached = new HomeRotationReads()
  let cursor = { epoch: 'first', sequence: 1 }
  let sourceReads = 0
  const reads: Pick<AgentSessionJournalReads, 'cursor' | 'continuationContext'> = {
    cursor: async () => cursor,
    continuationContext: async () => {
      sourceReads += 1
      return { cursor, items: [], submissions: [], continued: [], truncated: false }
    }
  }
  await expect(cached.summarySource('home', cursor, reads, Date.now())).rejects.toThrow(
    'No readable'
  )
  for (let tick = 0; tick < 14; tick++) {
    vi.advanceTimersByTime(60_000)
    expect(await cached.summarySource('home', cursor, reads, Date.now())).toBeNull()
  }
  expect(sourceReads).toBe(1)
  vi.advanceTimersByTime(60_000)
  await expect(cached.summarySource('home', cursor, reads, Date.now())).rejects.toThrow(
    'No readable'
  )
  cursor = { ...cursor, sequence: 2 }
  await expect(cached.summarySource('home', cursor, reads, Date.now())).rejects.toThrow(
    'No readable'
  )
  expect(sourceReads).toBe(3)
})
