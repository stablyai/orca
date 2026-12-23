import { expect, it, vi } from 'vitest'
import type {
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalItemIdentity } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import { agentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { StructuredAgentSessionEventSink } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import '../items/codex-structured-item-translation'
import { createCodexJournalTranslator } from './codex-structured-journal-translation'

import '../prompts/codex-structured-prompt-replies'
import type { CodexStructuredSessionEvent } from '../session-lifecycle/codex-structured-session-state'

const SESSION_ID = 'session-1'
const THREAD_ID = 'thread-abc'

type Row = { key: string; body: AgentJournalItemBody }

function recorder() {
  const rows: Row[] = []
  const tombstones: string[] = []
  const bound: [string, string, string][] = []
  let publishes = 0
  const sink: StructuredAgentSessionEventSink = {
    appendItem: (identity: AgentJournalItemIdentity, body) =>
      rows.push({ key: agentJournalItemKey(identity), body }),
    appendTombstone: (identity) => tombstones.push(agentJournalItemKey(identity)),
    publish: () => {
      publishes += 1
    }
  }
  return {
    sink,
    rows,
    tombstones,
    bound,
    publishes: () => publishes,
    bindPromptItemId: (journalItemId: string, threadId: string, promptKey: string) =>
      bound.push([journalItemId, threadId, promptKey])
  }
}

function notification(method: string, params: unknown): CodexStructuredSessionEvent {
  return { type: 'notification', sessionId: SESSION_ID, threadId: THREAD_ID, method, params }
}

it('shows a paused Codex reply tail without saving it', () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  try {
    const tap = recorder()
    let read: (epoch: string) => readonly AgentJournalRenderItem[] = () => []
    const shown: string[] = []
    tap.sink.tryAppendItem = (identity, body, _options, onCommitted) => {
      tap.rows.push({ key: agentJournalItemKey(identity), body })
      onCommitted?.(
        {
          itemId: agentJournalItemKey(identity),
          revision: tap.rows.length,
          sequence: 3,
          observedAt: 1,
          body
        },
        'epoch'
      )
      return { accepted: true }
    }
    tap.sink.bindLiveText = (source) => {
      if (!source.has) {
        read = source.read
      }
      return () => {}
    }
    tap.sink.publishLiveText = () => {
      for (const item of read('epoch')) {
        if (item.body.kind === 'message' && item.body.blocks[0]?.type === 'text') {
          shown.push(item.body.blocks[0].text)
        }
      }
      return { accepted: true }
    }
    const translator = createCodexJournalTranslator({ sink: tap.sink })
    const delta = (text: string) =>
      translator.handle(notification('item/agentMessage/delta', { itemId: 'reply', delta: text }))
    const prefix = 'a'.repeat(20000)
    delta(prefix)
    vi.advanceTimersByTime(60)
    const saves = tap.rows.length
    delta(' paused tail')
    vi.advanceTimersByTime(60)
    expect(shown).toEqual([`${prefix} paused tail`])
    expect(tap.rows).toHaveLength(saves)
    vi.advanceTimersByTime(9_000)
    expect(tap.rows).toHaveLength(saves)
    vi.advanceTimersByTime(1_000)
    expect(tap.rows).toHaveLength(saves + 1)
    translator.dispose()
  } finally {
    vi.useRealTimers()
  }
})

it('throttles 4 KB and 16 KB Codex streamed replies to ~5 and ~6 checkpoints without losing live frames or final text', () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  try {
    const runReply = (chunks: number, chunkSize: number, stepMs: number, tail: string) => {
      const tap = recorder()
      let read: (epoch: string) => readonly AgentJournalRenderItem[] = () => []
      const shown: string[] = []
      const replySaves: string[] = []
      tap.sink.tryAppendItem = (identity, body, _options, onCommitted) => {
        tap.rows.push({ key: agentJournalItemKey(identity), body })
        if (body.kind === 'message' && body.blocks[0]?.type === 'text') {
          replySaves.push(body.blocks[0].text)
        }
        onCommitted?.(
          {
            itemId: agentJournalItemKey(identity),
            revision: tap.rows.length,
            sequence: 3,
            observedAt: 1,
            body
          },
          'epoch'
        )
        return { accepted: true }
      }
      tap.sink.bindLiveText = (source) => {
        if (!source.has) {
          read = source.read
        }
        return () => {}
      }
      tap.sink.publishLiveText = () => {
        for (const item of read('epoch')) {
          if (item.body.kind === 'message' && item.body.blocks[0]?.type === 'text') {
            shown.push(item.body.blocks[0].text)
          }
        }
        return { accepted: true }
      }
      const translator = createCodexJournalTranslator({
        sink: tap.sink,
        sessionId: SESSION_ID,
        primaryThreadId: () => THREAD_ID
      })
      let expected = ''
      for (let i = 0; i < chunks; i += 1) {
        const chunk = String.fromCharCode(65 + (i % 26)).repeat(chunkSize)
        expected += chunk
        translator.handle(
          notification('item/agentMessage/delta', { itemId: 'reply', delta: chunk })
        )
        // Interleaved tokenUsage must not force-flush buffered stream checkpoints.
        if (i % 5 === 0) {
          translator.handle(
            notification('thread/tokenUsage/updated', {
              tokenUsage: { last: { totalTokens: 10_000 + i * 50 }, modelContextWindow: 200_000 }
            })
          )
        }
        vi.advanceTimersByTime(stepMs)
      }
      if (tail) {
        expected += tail
        translator.handle(notification('item/agentMessage/delta', { itemId: 'reply', delta: tail }))
      }
      translator.flush()
      translator.dispose()
      return { replySaves, shown, expected }
    }

    const fourKb = runReply(64, 64, 200, '')
    expect(fourKb.replySaves).toHaveLength(5)
    expect(fourKb.replySaves.at(-1)).toBe(fourKb.expected)
    expect(fourKb.shown.length).toBeGreaterThanOrEqual(50)

    const sixteenKb = runReply(102, 160, 100, 'z'.repeat(64))
    expect(sixteenKb.replySaves).toHaveLength(6)
    expect(sixteenKb.replySaves.at(-1)).toBe(sixteenKb.expected)
    expect(sixteenKb.shown.length).toBeGreaterThanOrEqual(90)
  } finally {
    vi.useRealTimers()
  }
})

it('keeps slow Codex command output progressing every ~2 s despite lacking live-text delivery', () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  try {
    const tap = recorder()
    tap.sink.tryAppendItem = (identity, body) => {
      tap.rows.push({ key: agentJournalItemKey(identity), body })
      return { accepted: true }
    }
    const translator = createCodexJournalTranslator({
      sink: tap.sink,
      sessionId: SESSION_ID,
      primaryThreadId: () => THREAD_ID
    })
    for (let sec = 0; sec < 10; sec += 1) {
      translator.handle(
        notification('item/commandExecution/outputDelta', {
          itemId: 'cmd-1',
          delta: `line-${sec}: ${'x'.repeat(56)}\n`
        })
      )
      vi.advanceTimersByTime(1_000)
    }
    const cmdRows = tap.rows.filter((r) => r.body.kind === 'tool-call')
    expect(cmdRows.length).toBeGreaterThanOrEqual(4)
    expect(cmdRows.length).toBeLessThanOrEqual(6)
    const lastBody = cmdRows.at(-1)?.body
    const lastOutput = lastBody?.kind === 'tool-call' ? (lastBody.output?.head ?? '') : ''
    expect(lastOutput.length).toBeGreaterThanOrEqual(500)
    translator.dispose()
  } finally {
    vi.useRealTimers()
  }
})
