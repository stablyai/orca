import { describe, expect, it } from 'vitest'
import type { AgentJournalRenderItem } from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import { boundedFrameItem, BOUNDED_FRAME_ROW_BYTES } from '../agent-session-bounded-frame-item'
import { measureHistoryItem, oversizedHistoryItem } from '../agent-session-history-page-bounds'

function message(deviceId: string): AgentJournalRenderItem {
  return {
    itemId: 'item',
    revision: 1,
    sequence: 7,
    observedAt: 1,
    body: {
      kind: 'message',
      role: 'user',
      blocks: [{ type: 'text', text: 'x'.repeat(1000000) }],
      typedBy: { by: 'device', deviceId }
    }
  }
}

describe('oversized history provenance', () => {
  it('preserves provenance and marks a replaced item', () => {
    const source = message('device')
    const marker = oversizedHistoryItem(source)
    expect(JSON.stringify(marker)).not.toContain('x'.repeat(1000000))
    expect(marker.sequence).toBe(7)
    expect(marker.shortened).toBe(true)
    expect(marker.body).toMatchObject({
      typedBy: { by: 'device', deviceId: 'device' },
      originalBytes: Buffer.byteLength(JSON.stringify(source))
    })
  })

  it('reports omitted provenance when it cannot fit a bounded marker', () => {
    const source = message('x'.repeat(BOUNDED_FRAME_ROW_BYTES * 2))
    const marker = boundedFrameItem(measureHistoryItem(source))
    expect(marker.bytes).toBeLessThanOrEqual(BOUNDED_FRAME_ROW_BYTES)
    expect(marker.item.body).toMatchObject({ typedByOmitted: true })
  })

  it('retains authorship, omission, and original size across body-less envelopes and re-shortening', () => {
    const source = message('device')
    const first = oversizedHistoryItem(source)
    expect(oversizedHistoryItem(first).body).toMatchObject({
      typedBy: { by: 'device', deviceId: 'device' },
      originalBytes: Buffer.byteLength(JSON.stringify(source))
    })
    const missing = oversizedHistoryItem(
      { ...source, body: undefined },
      { originalBytes: 1000000, typedByOmitted: true }
    )
    expect(oversizedHistoryItem(missing).body).toMatchObject({
      typedByOmitted: true,
      originalBytes: 1000000
    })
    const alreadyShortened = oversizedHistoryItem({ ...source, shortened: true })
    expect(alreadyShortened.body).not.toHaveProperty('originalBytes')
  })

  it('excludes dropped providerParentRef when sizing typedBy for bounded frames', () => {
    const source: AgentJournalRenderItem = {
      ...message('device'),
      providerParentRef: 'p'.repeat(BOUNDED_FRAME_ROW_BYTES)
    }
    expect(oversizedHistoryItem(source).body).toMatchObject({ typedByOmitted: true })
    const frameMarker = boundedFrameItem(measureHistoryItem(source))
    expect(frameMarker.bytes).toBeLessThanOrEqual(BOUNDED_FRAME_ROW_BYTES)
    expect(frameMarker.item).not.toHaveProperty('providerParentRef')
    expect(frameMarker.item.body).toMatchObject({
      typedBy: { by: 'device', deviceId: 'device' }
    })
  })
})
