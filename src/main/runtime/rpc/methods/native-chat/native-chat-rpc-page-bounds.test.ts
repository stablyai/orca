import { describe, expect, it } from 'vitest'
import type { NativeChatMessage } from '../../../../../shared/native-chat/native-chat-types'
import { boundJournalKeyComponent } from '../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { HISTORY_PAGE_CONTENT_BUDGET_BYTES } from '../../../../native-chat/agent-session-wire/publication/history/agent-session-history-page-bounds'
import {
  boundNativeChatRpcPageByBytes,
  nativeChatRpcAppendBatches,
  nativeChatRpcStreamBatches
} from './native-chat-rpc-page-bounds'

const BUDGET_BYTES = 1024
const HUGE = 'x'.repeat(4096)

function row(
  id: string,
  role: NativeChatMessage['role'],
  text: string,
  offset: number
): NativeChatMessage {
  return {
    id,
    role,
    blocks: [{ type: 'text', text }],
    timestamp: 1_700_000_000_000 + offset,
    source: 'transcript',
    transcriptOffset: offset
  }
}

describe('boundNativeChatRpcPageByBytes', () => {
  it('collapses a split row to one system placeholder under the semantic id', () => {
    const page = boundNativeChatRpcPageByBytes(
      [row('msg:reasoning', 'reasoning', HUGE, 7), row('msg', 'assistant', HUGE, 7)],
      false,
      0,
      BUDGET_BYTES
    )

    expect(page.messages).toMatchObject([
      { id: 'msg', role: 'system', transcriptOffset: 7, blocks: [{ type: 'text' }] }
    ])
  })
})

describe('nativeChatRpcAppendBatches', () => {
  it('bounds appended rows as system placeholders under the semantic id', () => {
    const batches = nativeChatRpcAppendBatches(
      [row('msg:reasoning', 'reasoning', HUGE, 7), row('msg', 'assistant', HUGE, 7)],
      BUDGET_BYTES
    )

    expect(batches.flat()).toMatchObject([{ id: 'msg', role: 'system' }])
  })

  it('keeps the exact projected id and role for an in-place update placeholder', () => {
    const batches = nativeChatRpcStreamBatches(
      [row('msg:reasoning', 'reasoning', HUGE, 7)],
      BUDGET_BYTES,
      true
    )

    expect(batches.flat()).toMatchObject([{ id: 'msg:reasoning', role: 'reasoning' }])
  })

  it('bounds every projected row of a group so an update cannot keep an omitted sibling stale', () => {
    const batches = nativeChatRpcStreamBatches(
      [row('msg:reasoning', 'reasoning', HUGE, 7), row('msg', 'assistant', HUGE, 7)],
      BUDGET_BYTES,
      true
    )

    expect(batches.flat().map(({ id, role }) => ({ id, role }))).toEqual([
      { id: 'msg:reasoning', role: 'reasoning' },
      { id: 'msg', role: 'assistant' }
    ])
    for (const message of batches.flat()) {
      expect(Buffer.byteLength(JSON.stringify(message))).toBeLessThan(BUDGET_BYTES)
      expect(JSON.stringify(message)).not.toContain(HUGE)
    }
  })

  it('bounds in-place and page placeholders whose row id exceeds the frame budget', () => {
    const hugeId = 'i'.repeat(2_100_000)
    const hugeRow = row(hugeId, 'assistant', HUGE, 7)
    const page = boundNativeChatRpcPageByBytes([hugeRow], false, 0, BUDGET_BYTES)
    const batches = nativeChatRpcStreamBatches([hugeRow], BUDGET_BYTES, true)
    const [placeholder] = batches.flat()

    expect(placeholder).toMatchObject({ id: page.messages[0]?.id, role: 'assistant' })
    expect(placeholder?.id.length).toBeLessThanOrEqual(1024)
    for (const batch of batches) {
      expect(Buffer.byteLength(JSON.stringify(batch))).toBeLessThanOrEqual(BUDGET_BYTES)
      expect(JSON.stringify(batch)).not.toContain(hugeId)
    }
  })

  it('keeps a fitting long OpenCode id stable when it becomes oversized in place', () => {
    const longId = `opencode-${'m'.repeat(1_500)}`
    const fitting = row(longId, 'assistant', 'short', 7)
    const page = boundNativeChatRpcPageByBytes(
      [fitting],
      false,
      0,
      HISTORY_PAGE_CONTENT_BUDGET_BYTES
    )
    expect(page.messages).toEqual([fitting])

    const grown = row(longId, 'assistant', 'x'.repeat(HISTORY_PAGE_CONTENT_BUDGET_BYTES), 7)
    const batches = nativeChatRpcStreamBatches([grown], HISTORY_PAGE_CONTENT_BUDGET_BYTES, true)
    expect(batches.flat()).toMatchObject([
      {
        id: boundJournalKeyComponent(longId),
        role: 'assistant',
        blocks: [{ type: 'text', presentation: 'history-item-too-large' }]
      }
    ])
    for (const batch of batches) {
      expect(Buffer.byteLength(JSON.stringify(batch))).toBeLessThanOrEqual(
        HISTORY_PAGE_CONTENT_BUDGET_BYTES
      )
      expect(JSON.stringify(batch)).not.toContain('x'.repeat(1_024))
    }

    const shrunk = row(longId, 'assistant', 'fits again', 7)
    expect(nativeChatRpcStreamBatches([shrunk], HISTORY_PAGE_CONTENT_BUDGET_BYTES, true)).toEqual([
      [shrunk]
    ])
  })
})
