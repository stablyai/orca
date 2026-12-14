import { describe, expect, it } from 'vitest'
import type { NativeChatMessage } from '../../../../../shared/native-chat/native-chat-types'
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
})
