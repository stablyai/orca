import { describe, expect, it } from 'vitest'
import {
  cardFits,
  LARK_CARD_MAX_BYTES,
  prepareAnswerDelivery,
  serializedCardByteLength
} from './lark-cards'

describe('prepareAnswerDelivery escaped byte limit', () => {
  it('falls back to file_upload when double-escaped card JSON exceeds the escaped limit', async () => {
    // Quotes expand when the card JSON is double-encoded inside Feishu's content string.
    const markdown = '"'.repeat(9_000)
    const delivery = await prepareAnswerDelivery({ markdown })

    expect(delivery.mode).toBe('file_upload')
    if (delivery.mode === 'file_upload') {
      expect(serializedCardByteLength(delivery.summaryCard)).toBeLessThanOrEqual(
        LARK_CARD_MAX_BYTES
      )
      expect(cardFits(delivery.summaryCard)).toBe(true)
    }
  })
})
