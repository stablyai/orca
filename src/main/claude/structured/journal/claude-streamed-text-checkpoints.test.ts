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
