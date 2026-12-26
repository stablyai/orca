import { describe, expect, it } from 'vitest'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionSubscribeEvent } from '../../../../../shared/agent-session/agent-session-wire'
import { boundedFrames } from './agent-session-bounded-frames'
import { BOUNDED_FRAME_CONTENT_BUDGET_BYTES } from './agent-session-history-page-bounds'
import { jsonBytes } from './json-string-shortening'

const EMPTY_SIDE = { queued: undefined, backgroundTasks: undefined }

function textItem(itemId: string, text: string, sequence = 1): AgentJournalRenderItem {
  return {
    itemId,
    revision: 1,
    sequence,
    observedAt: 1,
    body: { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text }] }
  }
}

function submission(clientMessageId: string, reason: string): AgentJournalSubmission {
  return {
    clientMessageId,
    fence: 1,
    payloadFingerprint: 'fp-1',
    dispatchState: 'rejected',
    providerItemId: null,
    reason,
    submittedAt: 1,
    resolvedAt: 2
  }
}

function batchEvent(
  batch: Extract<AgentSessionSubscribeEvent, { type: 'batch' }>['batch']
): Extract<AgentSessionSubscribeEvent, { type: 'batch' }> {
  return {
    type: 'batch',
    sessionId: 'session-1',
    fence: 1,
    batch
  }
}

describe('boundedFrames', () => {
  it('bounds a single over-budget item in place without overflowing the call stack', () => {
    const oversized = textItem('item-1', 'x'.repeat(BOUNDED_FRAME_CONTENT_BUDGET_BYTES + 1024))
    const frames = boundedFrames(
      batchEvent({
        cursor: { epoch: 'e1', sequence: 2 },
        items: [oversized],
        submissions: [],
        removedItemIds: []
      }),
      EMPTY_SIDE,
      { epoch: 'e1', sequence: 1 }
    )

    expect(frames).toHaveLength(1)
    const frame = frames[0]
    expect(frame?.type).toBe('batch')
    if (frame?.type !== 'batch') {
      throw new Error('expected batch frame')
    }
    expect(frame.batch.items).toHaveLength(1)
    expect(frame.batch.items[0]?.shortened).toBe(true)
    expect(jsonBytes(frame.batch)).toBeLessThanOrEqual(BOUNDED_FRAME_CONTENT_BUDGET_BYTES)
  })

  it('splits an over-budget batch with one item and one submission across separate frames', () => {
    const halfPlus = Math.floor(BOUNDED_FRAME_CONTENT_BUDGET_BYTES / 2) + 4096
    const frames = boundedFrames(
      batchEvent({
        cursor: { epoch: 'e1', sequence: 5 },
        items: [textItem('item-1', 'a'.repeat(halfPlus), 5)],
        submissions: [submission('msg-1', 'b'.repeat(halfPlus))],
        removedItemIds: []
      }),
      EMPTY_SIDE,
      { epoch: 'e1', sequence: 4 }
    )

    expect(frames).toHaveLength(2)
    const [first, second] = frames
    if (first?.type !== 'batch' || second?.type !== 'batch') {
      throw new Error('expected batch frames')
    }
    expect(first.batch.cursor).toEqual({ epoch: 'e1', sequence: 4 })
    expect(first.batch.items.map((item) => item.itemId)).toEqual(['item-1'])
    expect(first.batch.submissions).toEqual([])
    expect(second.batch.cursor).toEqual({ epoch: 'e1', sequence: 5 })
    expect(second.batch.items).toEqual([])
    expect(second.batch.submissions.map((entry) => entry.clientMessageId)).toEqual(['msg-1'])
    expect(jsonBytes(first.batch)).toBeLessThanOrEqual(BOUNDED_FRAME_CONTENT_BUDGET_BYTES)
    expect(jsonBytes(second.batch)).toBeLessThanOrEqual(BOUNDED_FRAME_CONTENT_BUDGET_BYTES)
  })

  it('shortens a single over-budget submission in place without overflowing the call stack', () => {
    const frames = boundedFrames(
      batchEvent({
        cursor: { epoch: 'e1', sequence: 3 },
        items: [],
        submissions: [submission('msg-1', 'r'.repeat(BOUNDED_FRAME_CONTENT_BUDGET_BYTES + 1024))],
        removedItemIds: []
      }),
      EMPTY_SIDE,
      { epoch: 'e1', sequence: 2 }
    )

    expect(frames).toHaveLength(1)
    const frame = frames[0]
    if (frame?.type !== 'batch') {
      throw new Error('expected batch frame')
    }
    expect(frame.batch.submissions).toHaveLength(1)
    expect(frame.batch.submissions[0]?.clientMessageId).toBe('msg-1')
    expect(jsonBytes(frame.batch)).toBeLessThanOrEqual(BOUNDED_FRAME_CONTENT_BUDGET_BYTES)
  })

  it('terminates on an indivisible over-budget removedItemIds batch without recursing', () => {
    const frames = boundedFrames(
      batchEvent({
        cursor: { epoch: 'e1', sequence: 4 },
        items: [],
        submissions: [],
        removedItemIds: ['x'.repeat(BOUNDED_FRAME_CONTENT_BUDGET_BYTES + 1024)]
      }),
      EMPTY_SIDE,
      { epoch: 'e1', sequence: 3 }
    )

    expect(frames).toHaveLength(1)
    const frame = frames[0]
    if (frame?.type !== 'batch') {
      throw new Error('expected batch frame')
    }
    expect(frame.batch.removedItemIds).toHaveLength(1)
  })
})
