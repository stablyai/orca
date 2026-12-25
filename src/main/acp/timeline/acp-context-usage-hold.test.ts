import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AntigravityContextObserver } from '../../antigravity/context-usage/antigravity-context-observer'
import type { AntigravityContextRead } from '../../foreign-sqlite-readers/antigravity-context-result'
import type { ProviderTimelineEvent } from '../../native-chat/agent-session-timeline/provider-timeline-event'
import { ANTIGRAVITY_ACP_DIALECT } from '../acp-dialects/antigravity-dialect'
import { AcpTimelineTranslator } from './acp-timeline-translator'

const match: AntigravityContextRead = {
  status: 'ok',
  total: 55,
  input: 10,
  cacheRead: 40,
  windowTokens: 512000,
  model: 'test',
  groups: [{ name: 'Tools', id: 'system_tools', tokens: 50 }]
}
const unavailable: AntigravityContextRead = { status: 'unavailable' }
const update = (used = 55) => ({ sessionUpdate: 'usage_update', used, size: 1048576 })

function setup(read: () => Promise<AntigravityContextRead>) {
  const lane = new AcpTimelineTranslator({ sessionId: 'root', dialect: ANTIGRAVITY_ACP_DIALECT })
  const events: ProviderTimelineEvent[] = []
  const store = new AntigravityContextObserver(read, Date.now)
  lane.context.observe(store, (batch) => events.push(...batch))
  const notify = (used = 55, sessionId = 'root') =>
    lane.notification('session/update', { sessionId, update: update(used) }, Date.now())
  return { lane, store, events, notify }
}

beforeEach(() => {
  vi.useFakeTimers({ now: 100 })
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.useRealTimers()
})

it('waits for the exact ACP total, keeping the original prompt join and the measured window on fallback', async () => {
  const reads: AntigravityContextRead[] = [{ ...match, total: 54 }, unavailable, match]
  const { lane, events, notify } = setup(async () => reads.shift() ?? unavailable)
  lane.openPrompt('a', 99)
  expect(notify()).toEqual([])
  lane.promptResult('a', { stopReason: 'end_turn' }, 101)
  await vi.advanceTimersByTimeAsync(79)
  expect(events).toEqual([])
  await vi.advanceTimersByTimeAsync(1)
  expect(events).toMatchObject([
    {
      type: 'context.usage',
      join: { thread: 'root', turn: 'prompt:a' },
      usage: {
        window: { tokens: 512000, capturedAt: 100 },
        used: {
          kind: 'report',
          model: 'unknown',
          usedTokens: 50,
          breakdownEstimated: true,
          categories: match.groups
        },
        lastRequest: {
          kind: 'measured',
          cacheReadTokens: 40,
          freshInputTokens: 10,
          capturedAt: 100
        }
      }
    }
  ])
  notify(56)
  await vi.advanceTimersByTimeAsync(500)
  expect(events[1]).toMatchObject({
    usage: {
      used: { kind: 'estimate', usage: { inputTokens: 56 } },
      window: { tokens: 512000 },
      lastRequest: { kind: 'unknown', capturedAt: 180 }
    }
  })
})

it('releases at the deadline and upgrades a late match even with stripped groups', async () => {
  const read = Promise.withResolvers<AntigravityContextRead>()
  const { events, notify } = setup(() => read.promise)
  notify()
  await vi.advanceTimersByTimeAsync(1199)
  expect(events).toEqual([])
  await vi.advanceTimersByTimeAsync(1)
  expect(events).toMatchObject([
    {
      usage: {
        window: { tokens: 1048576 },
        used: { kind: 'estimate' },
        lastRequest: { kind: 'unknown' }
      }
    }
  ])
  read.resolve({ ...match, groups: null })
  await vi.advanceTimersByTimeAsync(0)
  expect(events[1]).toMatchObject({
    usage: {
      used: { kind: 'report', categories: [] },
      lastRequest: { kind: 'measured', capturedAt: 100 }
    }
  })
})

it('replaces the target without overlapping reads, even if the obsolete result matches the new total', async () => {
  const read = Promise.withResolvers<AntigravityContextRead>()
  let started = 0
  const { events, notify } = setup(async () => (++started === 1 ? read.promise : match))
  notify(54)
  notify()
  expect(started).toBe(1)
  read.resolve({ ...match, input: 50, cacheRead: 0 })
  await vi.advanceTimersByTimeAsync(1200)
  expect(events).toMatchObject([
    { usage: { lastRequest: { kind: 'measured', cacheReadTokens: 40 } } }
  ])
})

it('ignores child and replay usage and invalidates a pending root read on successful compaction', async () => {
  const read = Promise.withResolvers<AntigravityContextRead>()
  let reads = 0
  const { lane, events, notify } = setup(() => {
    reads++
    return read.promise
  })
  notify(55, 'child')
  lane.beginLoad()
  notify()
  // The newest row may still hold a measured split, which the replayed count must not inherit.
  expect(lane.finishLoad()).toMatchObject([
    { usage: { used: { kind: 'estimate' }, lastRequest: { kind: 'unknown' } } }
  ])
  expect(reads).toBe(0)
  lane.openPrompt('a', 1)
  notify()
  lane.promptResult('a', { stopReason: 'end_turn' }, 2)
  lane.openPrompt('b', 3, 'compact:1')
  notify(56)
  expect(lane.promptResult('b', { stopReason: 'end_turn' }, 4)).toContainEqual(
    expect.objectContaining({
      type: 'context.usage',
      usage: {
        used: { kind: 'unknown', capturedAt: 4 },
        lastRequest: { kind: 'unknown', capturedAt: 4 }
      }
    })
  )
  read.resolve(match)
  await vi.advanceTimersByTimeAsync(1200)
  expect(reads).toBe(1)
  expect(events).toEqual([])
})

it('flushes a held estimate synchronously exactly once on disposal', async () => {
  const { lane, notify, events } = setup(async () => match)
  notify()
  lane.dispose()
  expect(events).toMatchObject([
    { usage: { used: { kind: 'estimate' }, lastRequest: { kind: 'unknown' } } }
  ])
  await vi.advanceTimersByTimeAsync(1200)
  expect(events).toHaveLength(1)
})

it('disables only this acquisition after three consecutive drift or missing results, excluding locks', async () => {
  const warning = vi.spyOn(console, 'warn').mockImplementation(() => {})
  for (const failure of [{ status: 'drift' }, { status: 'unavailable', missing: true }] as const) {
    let locked = true
    const { store, notify, events } = setup(async () => (locked ? unavailable : failure))
    notify()
    await vi.advanceTimersByTimeAsync(500)
    expect(store.healthy).toBe(true)
    locked = false
    // Retries of one update count once, so a database that is late to appear keeps the reader.
    for (const used of [56, 57]) {
      notify(used)
      await vi.advanceTimersByTimeAsync(500)
    }
    expect(store.healthy).toBe(true)
    notify(58)
    await vi.advanceTimersByTimeAsync(500)
    expect(store.healthy).toBe(false)
    expect(events.at(-1)).toMatchObject({
      usage: { used: { kind: 'estimate', usage: { inputTokens: 58 } } }
    })
    expect(notify(59)).toMatchObject([
      { usage: { lastRequest: { kind: 'unknown' }, used: { kind: 'estimate' } } }
    ])
  }
  expect(warning).toHaveBeenCalledTimes(2)
})
