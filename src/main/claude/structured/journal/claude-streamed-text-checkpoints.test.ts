import { afterEach, expect, it, vi } from 'vitest'
import type { AgentJournalRenderItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import {
  bindClaudeUnsavedText,
  createClaudeStreamedTextCheckpoints
} from './claude-streamed-text-checkpoints'
import { ClaudeSubagentIdentities } from '../../subagents/claude-subagent-identities'
import { claudeStreamingMessageBody } from './claude-structured-item-translation'

afterEach(() => vi.useRealTimers())

const textOf = (item: AgentJournalRenderItem): string =>
  item.body.kind === 'message' && item.body.blocks[0]?.type === 'text'
    ? item.body.blocks[0].text
    : ''

function harness() {
  let read: (epoch: string) => readonly AgentJournalRenderItem[] = () => []
  let unsavedSource: { has?: (epoch: string) => boolean; flush: () => void } | undefined
  const shown: string[] = []
  const saved: string[] = []
  const sink = {
    bindLiveText: (source: {
      read: (epoch: string) => readonly AgentJournalRenderItem[]
      has?: (epoch: string) => boolean
      flush: () => void
    }) => {
      if (source.has) {
        unsavedSource = source
      } else {
        read = source.read
      }
      return () => {}
    },
    publishLiveText: () => {
      shown.push(...read('epoch').map(textOf))
      return { accepted: true as const }
    }
  }
  const checkpoints = createClaudeStreamedTextCheckpoints({
    producer: new ClaudeSubagentIdentities({}).linkage,
    sink,
    liveBody: claudeStreamingMessageBody,
    persist: (_identity, text, _options, _ended, onCommitted) => {
      saved.push(text)
      onCommitted?.(
        {
          itemId: 'reply',
          revision: saved.length,
          sequence: 7,
          observedAt: 1,
          body: claudeStreamingMessageBody(text)
        },
        'epoch'
      )
    }
  })
  const unbind = bindClaudeUnsavedText(sink, [checkpoints])
  return {
    checkpoints,
    saved,
    shown,
    relayAckFlush: () => {
      const hasUnsaved = unsavedSource?.has?.('epoch') ?? false
      unsavedSource?.flush()
      return hasUnsaved
    },
    dispose: () => {
      unbind()
      checkpoints.dispose()
    }
  }
}

it('shows a long reply’s paused tail from memory before saving it at the 10 s max dirty age', () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  const run = harness()
  const identity = { provider: 'orca' as const, clientMessageId: 'reply' }
  const prefix = 'a'.repeat(20000)
  run.checkpoints.append(identity, prefix)
  vi.advanceTimersByTime(60)
  expect(run.saved).toEqual([prefix])
  run.checkpoints.append(identity, ' paused tail')
  vi.advanceTimersByTime(60)
  expect(run.shown).toEqual([`${prefix} paused tail`])
  expect(run.saved).toEqual([prefix])
  vi.advanceTimersByTime(9_000)
  expect(run.saved).toEqual([prefix])
  vi.advanceTimersByTime(1_000)
  expect(run.saved).toEqual([prefix, `${prefix} paused tail`])
  run.checkpoints.append(identity, ' final tail')
  run.checkpoints.finish({ completedAt: 20_000 })
  expect(run.saved).toEqual([prefix, `${prefix} paused tail`, `${prefix} paused tail final tail`])
  run.dispose()
})

it('throttles 4 KB and 16 KB streamed replies to ~5 and ~6 checkpoints while keeping live text and exact final text', () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })

  // 4 KB reply streamed over ~12.8 s (64 chars per 200 ms)
  const fourKb = harness()
  const id4 = { provider: 'orca' as const, clientMessageId: 'reply-4k' }
  let expected4 = ''
  for (let i = 0; i < 64; i += 1) {
    const chunk = String.fromCharCode(65 + (i % 26)).repeat(64)
    expected4 += chunk
    fourKb.checkpoints.append(id4, chunk)
    vi.advanceTimersByTime(200)
  }
  fourKb.checkpoints.finish({ completedAt: 13_000 })
  expect(fourKb.saved).toHaveLength(5)
  expect(fourKb.saved.at(-1)).toBe(expected4)
  expect(fourKb.shown.length).toBeGreaterThanOrEqual(50)
  fourKb.dispose()

  // 16 KB reply streamed over ~10 s (160 chars per 100 ms)
  const sixteenKb = harness()
  const id16 = { provider: 'orca' as const, clientMessageId: 'reply-16k' }
  let expected16 = ''
  for (let i = 0; i < 102; i += 1) {
    const chunk = String.fromCharCode(97 + (i % 26)).repeat(160)
    expected16 += chunk
    sixteenKb.checkpoints.append(id16, chunk)
    vi.advanceTimersByTime(100)
  }
  const tail16 = 'z'.repeat(64)
  expected16 += tail16
  sixteenKb.checkpoints.append(id16, tail16)
  sixteenKb.checkpoints.finish({ completedAt: 11_000 })
  expect(sixteenKb.saved).toHaveLength(6)
  expect(sixteenKb.saved.at(-1)).toBe(expected16)
  expect(sixteenKb.shown.length).toBeGreaterThanOrEqual(90)
  sixteenKb.dispose()
})

it('bounds hard-crash exposure to 2 s after a burst and flushes immediately on relay ack', () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  const run = harness()
  const identity = { provider: 'orca' as const, clientMessageId: 'burst' }
  run.checkpoints.append(identity, 'a'.repeat(100))
  vi.advanceTimersByTime(60)
  expect(run.saved).toHaveLength(1)

  // Large burst arrives 100 ms later: suppressed by 2,000 ms minimum interval, shown live immediately.
  run.checkpoints.append(identity, 'b'.repeat(2000))
  vi.advanceTimersByTime(100)
  expect(run.saved).toHaveLength(1)
  expect(run.shown.at(-1)).toBe(`${'a'.repeat(100)}${'b'.repeat(2000)}`)

  // After remaining cooldown (total 2,000 ms since checkpoint 1), trailing timer persists it once.
  vi.advanceTimersByTime(1900)
  expect(run.saved).toHaveLength(2)
  expect(run.saved.at(-1)).toBe(`${'a'.repeat(100)}${'b'.repeat(2000)}`)

  // Another small tail is flushed immediately by a relay ack (normal restart / hand-off).
  run.checkpoints.append(identity, ' tail-before-restart')
  vi.advanceTimersByTime(60)
  expect(run.saved).toHaveLength(2)
  expect(run.relayAckFlush()).toBe(true)
  expect(run.saved).toHaveLength(3)
  expect(run.saved.at(-1)).toBe(`${'a'.repeat(100)}${'b'.repeat(2000)} tail-before-restart`)
  run.dispose()
})

it('bounds slow-stream hard-crash loss to 10 s with ~5 mid-stream writes over 50 s', () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  const run = harness()
  const identity = { provider: 'orca' as const, clientMessageId: 'slow-stream' }
  let expected = ''
  let dirtySince: number | null = null
  let maxUnsavedAgeMs = 0
  let lastSavedCount = 0

  for (let sec = 0; sec < 50; sec += 1) {
    const chunk = String.fromCharCode(65 + (sec % 26)).repeat(64)
    expected += chunk
    if (dirtySince === null) {
      dirtySince = performance.now()
    }
    run.checkpoints.append(identity, chunk)
    for (let step = 0; step < 10; step += 1) {
      vi.advanceTimersByTime(100)
      if (run.saved.length > lastSavedCount) {
        if (dirtySince !== null) {
          maxUnsavedAgeMs = Math.max(maxUnsavedAgeMs, performance.now() - dirtySince)
        }
        lastSavedCount = run.saved.length
        dirtySince = run.saved.at(-1) === expected ? null : performance.now()
      } else if (dirtySince !== null) {
        maxUnsavedAgeMs = Math.max(maxUnsavedAgeMs, performance.now() - dirtySince)
      }
    }
  }
  const midStreamWrites = run.saved.length
  run.checkpoints.finish({ completedAt: 51_000 })
  expect(midStreamWrites).toBeGreaterThanOrEqual(4)
  expect(midStreamWrites).toBeLessThanOrEqual(6)
  expect(maxUnsavedAgeMs).toBeLessThanOrEqual(10_000)
  expect(run.saved.at(-1)).toBe(expected)
  run.dispose()
})

it('preserves full buffered text when coalescer eviction drops the oldest stream', () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  const run = harness()
  const oldest = { provider: 'orca' as const, clientMessageId: 'stream-0' }
  for (let i = 0; i < 256; i += 1) {
    const id = i === 0 ? oldest : { provider: 'orca' as const, clientMessageId: `stream-${i}` }
    run.checkpoints.append(id, 'x'.repeat(64))
  }
  run.checkpoints.flush()

  // Append below checkpoint gate and let one 60 ms window skip emission before eviction.
  run.checkpoints.append(oldest, ' UNSAVED TAIL')
  vi.advanceTimersByTime(60)
  run.checkpoints.append(
    { provider: 'orca' as const, clientMessageId: 'stream-256' },
    'y'.repeat(64)
  )
  run.checkpoints.finish({ completedAt: 5_000 })

  expect(run.saved).toContain(`${'x'.repeat(64)} UNSAVED TAIL`)
  run.dispose()
})
